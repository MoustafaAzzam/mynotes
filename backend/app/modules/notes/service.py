"""Notes use cases (T070; research R6, R7; FR-NOTE-01..06, -09, -10, -12).

Create and Save validate the rich-text document, derive `content_text` on the server, and run
in the request's single `user_tx`. Save is optimistic: it needs the version the client loaded
(`If-Match`) and answers 409 with the current version when someone saved in between.
"""

from __future__ import annotations

import re
import unicodedata
import uuid
from typing import Any

from sqlalchemy import Row
from sqlalchemy.ext.asyncio import AsyncConnection

from app.core.exceptions import (
    NoteVersionConflict,
    NotFound,
    PayloadTooLarge,
    PreconditionRequired,
    ValidationAppError,
)
from app.core.richtext import ContentTooLarge, validate_doc
from app.modules.attachments import repo as attachments_repo
from app.modules.attachments.filetypes import IMAGE_TYPES
from app.modules.notes import cursor as cursors
from app.modules.notes import repo
from app.modules.notes.cursor import Order, Sort
from app.modules.notes.schemas import (
    Attachment,
    Note,
    NoteCreate,
    NotePage,
    NoteSave,
    NoteSummary,
    TagRef,
)
from app.modules.tags import repo as tags_repo

# A strong ETag holding the note version: "3" (an unquoted 3 is accepted too).
_IF_MATCH_RE = re.compile(r'^\s*"?([1-9][0-9]{0,17})"?\s*$')


def etag(version: int) -> str:
    return f'"{version}"'


def parse_if_match(header: str | None) -> int:
    """The version from `If-Match`, or 428 when it is missing or not a version."""
    match = _IF_MATCH_RE.match(header or "")
    if match is None:
        raise PreconditionRequired()
    return int(match.group(1))


def _values(body: NoteCreate | NoteSave) -> repo.NoteValues:
    try:
        result = validate_doc(body.content)
    except ContentTooLarge as exc:
        raise PayloadTooLarge(str(exc)) from None
    # Every image/file node must point at an attachment listed in this save (contract
    # `saveNote`), so a document can never reference an attachment the save doesn't own.
    if not result.attachment_ids <= set(body.attachment_ids):
        raise ValidationAppError(
            [
                {
                    "field": "content",
                    "message": "The note refers to an attachment that is not part of it.",
                }
            ]
        )
    return repo.NoteValues(
        title=body.title,
        content=body.content,
        # NFC like the title and the search query, so text pasted in decomposed form (e.g. from
        # macOS) is still found (US3 review).
        content_text=unicodedata.normalize("NFC", result.text),
        color=body.color,
        is_pinned=body.is_pinned,
    )


async def _check_associations(
    conn: AsyncConnection,
    user_id: uuid.UUID,
    body: NoteCreate | NoteSave,
    note_id: uuid.UUID | None = None,
) -> None:
    """404 unless every tag (and attachment) id is the caller's own, revealing nothing about
    ids that belong to someone else (data-model "Validation rules")."""
    if await tags_repo.owned_ids(conn, user_id, body.tag_ids) != set(body.tag_ids):
        # Same 404 for someone else's tag and a deleted one (no existence leak). `details.field`
        # tells the editor it is a tag, not the note, that is gone (US3 review).
        raise NotFound(
            "A tag on this note no longer exists. Remove it, then save again.",
            details={"field": "tag_ids"},
        )
    # Usable attachments: the caller's unexpired staged ones, and those already on this note
    # (rows are locked until commit). Anything else (someone else's, discarded, expired, on
    # another note) is the same 404.
    usable = await attachments_repo.usable_ids(conn, user_id, note_id, body.attachment_ids)
    if usable != set(body.attachment_ids):
        # The ids are the caller's own request, so naming which ones failed reveals nothing,
        # and lets the editor mark those files (US5 review).
        missing = [str(i) for i in body.attachment_ids if i not in usable]
        raise NotFound(
            "A file on this note is no longer available. Remove it, then save again.",
            details={"field": "attachment_ids", "missing_ids": missing},
        )


def _summary_fields(row: Row[Any]) -> dict[str, Any]:
    return {
        "id": row.id,
        "title": row.title,
        "snippet": row.snippet,
        "is_pinned": row.is_pinned,
        "color": row.color,
        "tags": [TagRef(**t) for t in repo.tags_of(row)],
        "attachment_count": row.attachment_count,
        "version": row.version,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


def _note(row: Row[Any]) -> Note:
    attachments = [
        Attachment(**a, is_image=a["content_type"] in IMAGE_TYPES) for a in repo.attachments_of(row)
    ]
    return Note(**_summary_fields(row), content=repo.content_of(row), attachments=attachments)


async def _load(conn: AsyncConnection, user_id: uuid.UUID, note_id: uuid.UUID) -> Note:
    row = await repo.get(conn, user_id, note_id)
    if row is None:
        raise NotFound()
    return _note(row)


async def create_note(conn: AsyncConnection, user_id: uuid.UUID, body: NoteCreate) -> Note:
    values = _values(body)
    await _check_associations(conn, user_id, body)
    note_id = await repo.insert(conn, user_id, values)
    await repo.set_tags(conn, user_id, note_id, body.tag_ids)
    await attachments_repo.set_for_note(conn, user_id, note_id, body.attachment_ids)
    return await _load(conn, user_id, note_id)


async def get_note(conn: AsyncConnection, user_id: uuid.UUID, note_id: uuid.UUID) -> Note:
    return await _load(conn, user_id, note_id)


async def save_note(
    conn: AsyncConnection,
    user_id: uuid.UUID,
    note_id: uuid.UUID,
    if_match: str | None,
    body: NoteSave,
) -> Note:
    expected = parse_if_match(if_match)
    values = _values(body)
    # Existence first: a caller who doesn't own the note gets the same 404 whatever else is
    # wrong with the request (no 409 or association error that would reveal it exists).
    current = await repo.current_version(conn, user_id, note_id, lock=True)
    if current is None:
        raise NotFound()
    # Version next: a draft from an older version gets the conflict, not an error about a tag
    # or file that a newer save removed (US5 review). Checked again atomically by `repo.save`.
    if current[0] != expected:
        raise NoteVersionConflict(current_version=current[0], current_updated_at=current[1])
    await _check_associations(conn, user_id, body, note_id)
    if await repo.save(conn, user_id, note_id, expected, values):
        # Same transaction as the note row: pin, color, tags, attachments and content commit
        # together. Attachments left out are deleted (their files queued for cleanup).
        await repo.set_tags(conn, user_id, note_id, body.tag_ids)
        await attachments_repo.set_for_note(conn, user_id, note_id, body.attachment_ids)
        return await _load(conn, user_id, note_id)
    # Zero rows: someone saved (or deleted) since the client loaded it. Re-select to tell the
    # two apart (R7).
    latest = await repo.current_version(conn, user_id, note_id)
    if latest is None:
        raise NotFound()
    raise NoteVersionConflict(current_version=latest[0], current_updated_at=latest[1])


async def delete_note(conn: AsyncConnection, user_id: uuid.UUID, note_id: uuid.UUID) -> None:
    """Permanent delete (FR-NOTE-07); not owned or already gone is the same 404."""
    if not await repo.delete(conn, user_id, note_id):
        raise NotFound()


async def list_notes(
    conn: AsyncConnection,
    user_id: uuid.UUID,
    *,
    sort: Sort,
    order: Order,
    limit: int,
    q: str | None,
    tag_id: uuid.UUID | None,
    cursor: str | None,
) -> NotePage:
    """One page, pinned first, then the chosen sort; `next_cursor` is null on the last page."""
    query_text = unicodedata.normalize("NFC", q).strip() if q else ""
    filter_key = cursors.filter_key(query_text, tag_id)
    query = repo.ListQuery(
        sort=sort,
        order=order,
        limit=limit,
        q=query_text or None,
        tag_id=tag_id,
        cursor=cursors.decode(cursor, sort, order, filter_key) if cursor else None,
    )
    rows = await repo.list_page(conn, user_id, query)
    page, more = rows[:limit], len(rows) > limit
    next_cursor = None
    if more:
        last = page[-1]
        next_cursor = cursors.encode(
            cursors.Cursor(
                filter=filter_key,
                sort=sort,
                order=order,
                pinned=last.is_pinned,
                key=last.sort_key,
                id=last.id,
            )
        )
    return NotePage(
        items=[NoteSummary(**_summary_fields(r)) for r in page], next_cursor=next_cursor
    )
