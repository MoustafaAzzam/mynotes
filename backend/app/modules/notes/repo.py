"""Notes data access (T069, T089, T090; research R7, R12). SQLAlchemy Core with bound
parameters only.

Every statement runs inside the caller's `user_tx` (RLS as the verified user) AND filters on
`user_id` explicitly, so a policy mistake alone can never expose another user's note
(defence in depth, Art. III.2).
"""

from __future__ import annotations

import json
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy import Row, bindparam, text
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, UUID
from sqlalchemy.ext.asyncio import AsyncConnection

from app.modules.notes.cursor import Cursor, Order, Sort

# The note's tags, alphabetical, as a JSON array of {id, name}.
_TAGS = (
    "coalesce((select json_agg(json_build_object('id', t.id, 'name', t.name)"
    "  order by t.normalized_name, t.id)"
    " from app.note_tags nt join app.tags t on t.id = nt.tag_id and t.user_id = nt.user_id"
    " where nt.note_id = n.id and nt.user_id = n.user_id), '[]'::json) as tags"
)
_ATTACHMENT_COUNT = (
    "(select count(*) from app.note_attachments a"
    " where a.note_id = n.id and a.user_id = n.user_id) as attachment_count"
)
# The note's attachments, oldest first, as a JSON array of Attachment fields (US5).
_ATTACHMENTS = (
    "coalesce((select json_agg(json_build_object('id', a.id,"
    " 'original_filename', a.original_filename, 'content_type', a.content_type,"
    " 'size_bytes', a.size_bytes, 'status', a.status, 'created_at', a.created_at)"
    "  order by a.created_at, a.id)"
    " from app.note_attachments a where a.note_id = n.id and a.user_id = n.user_id),"
    " '[]'::json) as attachments"
)
_SUMMARY_COLUMNS = (
    "n.id, n.title, left(n.content_text, 200) as snippet, n.color, n.is_pinned, n.version,"
    f" n.created_at, n.updated_at, {_TAGS}, {_ATTACHMENT_COUNT}"
)
_COLUMNS = f"{_SUMMARY_COLUMNS}, n.content, {_ATTACHMENTS}"


@dataclass(frozen=True)
class NoteValues:
    """The fields a Save writes. `content_text` is always derived by the service."""

    title: str
    content: dict[str, Any]
    content_text: str
    color: str | None
    is_pinned: bool


def _params(user_id: uuid.UUID, values: NoteValues) -> dict[str, Any]:
    return {
        "user_id": user_id,
        "title": values.title,
        "content": values.content,
        "content_text": values.content_text,
        "color": values.color,
        "is_pinned": values.is_pinned,
    }


_INSERT = text(
    "insert into app.notes (user_id, title, content, content_text, color, is_pinned)"
    " values (:user_id, :title, :content, :content_text, :color, :is_pinned)"
    " returning id"
).bindparams(bindparam("content", type_=JSONB))

# S608: the f-strings in this module only splice fixed SQL fragments; values are bound.
_GET = text(
    f"select {_COLUMNS} from app.notes n where n.id = :id and n.user_id = :user_id"  # noqa: S608
)

# Optimistic concurrency (R7): the row changes only if nobody saved since `expected`. Under
# READ COMMITTED a concurrent save blocks on the row lock, then re-checks `version` against
# the committed row, so exactly one of two racing saves matches.
_SAVE = text(
    "update app.notes"
    " set title = :title, content = :content, content_text = :content_text,"
    "     color = :color, is_pinned = :is_pinned,"
    "     version = version + 1, updated_at = now()"
    " where id = :id and user_id = :user_id and version = :expected"
    " returning id"
).bindparams(bindparam("content", type_=JSONB))

_CURRENT_VERSION = text(
    "select version, updated_at from app.notes where id = :id and user_id = :user_id"
)
# Same, locking the note until commit (the lock the save's UPDATE takes anyway): a save
# checks the version and then the attachments, and a concurrent save must not slip in
# between (US5 review round 2).
_CURRENT_VERSION_FOR_UPDATE = text(
    "select version, updated_at from app.notes where id = :id and user_id = :user_id"
    " for no key update"
)

_UUIDS = ARRAY(UUID(as_uuid=True))

# Assignments are replaced by the complete desired set (contract `saveNote`, research R7).
_UNTAG = text(
    "delete from app.note_tags"
    " where note_id = :id and user_id = :user_id and not (tag_id = any(:tag_ids))"
).bindparams(bindparam("tag_ids", type_=_UUIDS))
_TAG = text(
    "insert into app.note_tags (note_id, tag_id, user_id)"
    " select :id, tag_id, :user_id from unnest(:tag_ids) as tag_id"
    " on conflict (note_id, tag_id) do nothing"
).bindparams(bindparam("tag_ids", type_=_UUIDS))


async def insert(conn: AsyncConnection, user_id: uuid.UUID, values: NoteValues) -> uuid.UUID:
    note_id: uuid.UUID = (await conn.execute(_INSERT, _params(user_id, values))).scalar_one()
    return note_id


async def get(conn: AsyncConnection, user_id: uuid.UUID, note_id: uuid.UUID) -> Row[Any] | None:
    return (await conn.execute(_GET, {"id": note_id, "user_id": user_id})).one_or_none()


async def save(
    conn: AsyncConnection,
    user_id: uuid.UUID,
    note_id: uuid.UUID,
    expected_version: int,
    values: NoteValues,
) -> bool:
    """True if saved; False when the note is missing, not owned, or at another version."""
    params = _params(user_id, values) | {"id": note_id, "expected": expected_version}
    return (await conn.execute(_SAVE, params)).first() is not None


async def set_tags(
    conn: AsyncConnection, user_id: uuid.UUID, note_id: uuid.UUID, tag_ids: Sequence[uuid.UUID]
) -> None:
    """Make the note's tags exactly `tag_ids` (already checked to be the user's own)."""
    params = {"id": note_id, "user_id": user_id, "tag_ids": list(tag_ids)}
    await conn.execute(_UNTAG, params)
    if tag_ids:
        await conn.execute(_TAG, params)


_DELETE = text("delete from app.notes where id = :id and user_id = :user_id returning id")


async def delete(conn: AsyncConnection, user_id: uuid.UUID, note_id: uuid.UUID) -> bool:
    """True if the note existed for this user. Tag links and attachment rows go with it (FK
    cascades); the attachment trigger queues their objects for cleanup (US5)."""
    return (await conn.execute(_DELETE, {"id": note_id, "user_id": user_id})).first() is not None


async def current_version(
    conn: AsyncConnection, user_id: uuid.UUID, note_id: uuid.UUID, *, lock: bool = False
) -> tuple[int, datetime] | None:
    """(version, updated_at) if the note exists for this user, else None. With `lock`, the
    note row stays locked until the transaction ends."""
    query = _CURRENT_VERSION_FOR_UPDATE if lock else _CURRENT_VERSION
    row = (await conn.execute(query, {"id": note_id, "user_id": user_id})).one_or_none()
    return None if row is None else (int(row.version), row.updated_at)


# ---------------------------------------------------------------------------------------------
# List, search, filter, sort (T090; research R12; FR-SEARCH-01, FR-SORT-*, FR-PIN-01)
# ---------------------------------------------------------------------------------------------

_SORT_COLUMN: dict[Sort, str] = {
    "updated_at": "n.updated_at",
    "created_at": "n.created_at",
    "title": "n.title_sort",
}


def like_pattern(query: str) -> str:
    """A substring pattern in which `%`, `_` and `\\` match literally."""
    escaped = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


@dataclass(frozen=True)
class ListQuery:
    sort: Sort = "updated_at"
    order: Order = "desc"
    limit: int = 30
    q: str | None = None
    tag_id: uuid.UUID | None = None
    cursor: Cursor | None = None


def _branch(query: ListQuery, *, pinned: bool, after: bool) -> str:
    """One pinned group, in sort order, optionally after the cursor.

    Each group is its own `is_pinned = …` query, so the (user_id, is_pinned, <sort>, id)
    indexes serve both directions with an equality on `is_pinned`. Mixing a pinned-first order
    with an ascending sort in one scan would need a sort step.
    """
    column = _SORT_COLUMN[query.sort]
    direction = "asc" if query.order == "asc" else "desc"
    compare = ">" if query.order == "asc" else "<"
    where = ["n.user_id = :user_id", f"n.is_pinned = {'true' if pinned else 'false'}"]
    if query.q:
        where.append(
            "(n.title ilike :pattern escape '\\' or n.content_text ilike :pattern escape '\\')"
        )
    if query.tag_id is not None:
        where.append(
            "exists (select 1 from app.note_tags f where f.note_id = n.id"
            " and f.user_id = n.user_id and f.tag_id = :tag_id)"
        )
    if after:
        where.append(f"({column}, n.id) {compare} (:after_key, :after_id)")
    return (
        f"(select {_SUMMARY_COLUMNS}, {column} as sort_key from app.notes n"  # noqa: S608
        f" where {' and '.join(where)}"
        f" order by {column} {direction}, n.id {direction} limit :fetch)"
    )


def list_statement(query: ListQuery) -> tuple[str, dict[str, Any]]:
    """SQL and parameters for one page (`limit + 1` rows, to tell whether more follow)."""
    cursor = query.cursor
    branches: list[str] = []
    if cursor is None:
        branches = [
            _branch(query, pinned=True, after=False),
            _branch(query, pinned=False, after=False),
        ]
    elif cursor.pinned:
        branches = [
            _branch(query, pinned=True, after=True),
            _branch(query, pinned=False, after=False),
        ]
    else:
        branches = [_branch(query, pinned=False, after=True)]
    direction = "asc" if query.order == "asc" else "desc"
    sql = (
        f"select * from ({' union all '.join(branches)}) page"  # noqa: S608
        f" order by page.is_pinned desc, page.sort_key {direction}, page.id {direction}"
        " limit :fetch"
    )
    params: dict[str, Any] = {"user_id": None, "fetch": query.limit + 1}
    if query.q:
        params["pattern"] = like_pattern(query.q)
    if query.tag_id is not None:
        params["tag_id"] = query.tag_id
    if cursor is not None:
        params["after_key"] = cursor.key
        params["after_id"] = cursor.id
    return sql, params


async def list_page(
    conn: AsyncConnection, user_id: uuid.UUID, query: ListQuery
) -> Sequence[Row[Any]]:
    sql, params = list_statement(query)
    params["user_id"] = user_id
    return (await conn.execute(text(sql), params)).all()


def content_of(row: Row[Any]) -> dict[str, Any]:
    """asyncpg returns jsonb as text unless a codec is set; accept both."""
    value = row.content
    loaded: dict[str, Any] = json.loads(value) if isinstance(value, str) else value
    return loaded


def attachments_of(row: Row[Any]) -> list[dict[str, Any]]:
    value = row.attachments
    loaded: list[dict[str, Any]] = json.loads(value) if isinstance(value, str) else value
    return loaded


def tags_of(row: Row[Any]) -> list[dict[str, Any]]:
    value = row.tags
    loaded: list[dict[str, Any]] = json.loads(value) if isinstance(value, str) else value
    return loaded
