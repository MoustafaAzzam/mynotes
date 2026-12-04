"""Notes use cases (T070; research R6, R7; FR-NOTE-01..06, -09, -10, -12).

Create and Save validate the rich-text document, derive `content_text` on the server, and run
in the request's single `user_tx`. Save is optimistic: it needs the version the client loaded
(`If-Match`) and answers 409 with the current version when someone saved in between.
"""

from __future__ import annotations

import re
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
from app.modules.notes import repo
from app.modules.notes.schemas import Note, NoteCreate, NotePage, NoteSave, NoteSummary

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
        content_text=result.text,
        color=body.color,
        is_pinned=body.is_pinned,
    )


def _check_associations(body: NoteCreate | NoteSave) -> None:
    # Tags arrive with US3 (T087+) and attachments with US5; until then no id can be owned, so
    # any id is unknown: 404 without revealing whether it exists for someone else.
    if body.tag_ids or body.attachment_ids:
        raise NotFound()


def _summary_fields(row: Row[Any]) -> dict[str, Any]:
    return {
        "id": row.id,
        "title": row.title,
        "snippet": row.snippet,
        "is_pinned": row.is_pinned,
        "color": row.color,
        "tags": [],
        "attachment_count": 0,
        "version": row.version,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


def _note(row: Row[Any]) -> Note:
    return Note(**_summary_fields(row), content=repo.content_of(row), attachments=[])


async def create_note(conn: AsyncConnection, user_id: uuid.UUID, body: NoteCreate) -> Note:
    values = _values(body)
    _check_associations(body)
    return _note(await repo.insert(conn, user_id, values))


async def get_note(conn: AsyncConnection, user_id: uuid.UUID, note_id: uuid.UUID) -> Note:
    row = await repo.get(conn, user_id, note_id)
    if row is None:
        raise NotFound()
    return _note(row)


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
    current = await repo.current_version(conn, user_id, note_id)
    if current is None:
        raise NotFound()
    _check_associations(body)
    row = await repo.save(conn, user_id, note_id, expected, values)
    if row is not None:
        return _note(row)
    # Zero rows: someone saved (or deleted) since the client loaded it. Re-select to tell the
    # two apart (R7).
    latest = await repo.current_version(conn, user_id, note_id)
    if latest is None:
        raise NotFound()
    raise NoteVersionConflict(current_version=latest[0], current_updated_at=latest[1])


async def list_notes(conn: AsyncConnection, user_id: uuid.UUID, limit: int) -> NotePage:
    rows = await repo.list_recent(conn, user_id, limit)
    return NotePage(items=[NoteSummary(**_summary_fields(r)) for r in rows], next_cursor=None)
