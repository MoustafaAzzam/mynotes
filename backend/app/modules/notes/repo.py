"""Notes data access (T069; research R7). SQLAlchemy Core with bound parameters only.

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
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncConnection

_COLUMNS = (
    "id, title, content, left(content_text, 200) as snippet, color, is_pinned, version,"
    " created_at, updated_at"
)
_SUMMARY_COLUMNS = (
    "id, title, left(content_text, 200) as snippet, color, is_pinned, version,"
    " created_at, updated_at"
)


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


# S608: the f-strings below only splice the fixed column lists above; values are bound.
_INSERT = text(
    "insert into app.notes (user_id, title, content, content_text, color, is_pinned)"  # noqa: S608
    " values (:user_id, :title, :content, :content_text, :color, :is_pinned)"
    f" returning {_COLUMNS}"
).bindparams(bindparam("content", type_=JSONB))

_GET = text(
    f"select {_COLUMNS} from app.notes where id = :id and user_id = :user_id"  # noqa: S608
)

# Optimistic concurrency (R7): the row changes only if nobody saved since `expected`. Under
# READ COMMITTED a concurrent save blocks on the row lock, then re-checks `version` against
# the committed row, so exactly one of two racing saves matches.
_SAVE = text(
    "update app.notes"  # noqa: S608
    " set title = :title, content = :content, content_text = :content_text,"
    "     color = :color, is_pinned = :is_pinned,"
    "     version = version + 1, updated_at = now()"
    " where id = :id and user_id = :user_id and version = :expected"
    f" returning {_COLUMNS}"
).bindparams(bindparam("content", type_=JSONB))

_CURRENT_VERSION = text(
    "select version, updated_at from app.notes where id = :id and user_id = :user_id"
)

_LIST_RECENT = text(
    f"select {_SUMMARY_COLUMNS} from app.notes where user_id = :user_id"  # noqa: S608
    " order by is_pinned desc, updated_at desc, id desc limit :limit"
)


async def insert(conn: AsyncConnection, user_id: uuid.UUID, values: NoteValues) -> Row[Any]:
    return (await conn.execute(_INSERT, _params(user_id, values))).one()


async def get(conn: AsyncConnection, user_id: uuid.UUID, note_id: uuid.UUID) -> Row[Any] | None:
    return (await conn.execute(_GET, {"id": note_id, "user_id": user_id})).one_or_none()


async def save(
    conn: AsyncConnection,
    user_id: uuid.UUID,
    note_id: uuid.UUID,
    expected_version: int,
    values: NoteValues,
) -> Row[Any] | None:
    """The saved row, or None when the note is missing, not owned, or at another version."""
    params = _params(user_id, values) | {"id": note_id, "expected": expected_version}
    return (await conn.execute(_SAVE, params)).one_or_none()


async def current_version(
    conn: AsyncConnection, user_id: uuid.UUID, note_id: uuid.UUID
) -> tuple[int, datetime] | None:
    """After a failed save: (version, updated_at) if the note exists for this user, else None."""
    row = (await conn.execute(_CURRENT_VERSION, {"id": note_id, "user_id": user_id})).one_or_none()
    return None if row is None else (int(row.version), row.updated_at)


async def list_recent(conn: AsyncConnection, user_id: uuid.UUID, limit: int) -> Sequence[Row[Any]]:
    """Pinned first, then most recently saved (T090 adds sort, search, filter and cursors)."""
    return (await conn.execute(_LIST_RECENT, {"user_id": user_id, "limit": limit})).all()


def content_of(row: Row[Any]) -> dict[str, Any]:
    """asyncpg returns jsonb as text unless a codec is set; accept both."""
    value = row.content
    loaded: dict[str, Any] = json.loads(value) if isinstance(value, str) else value
    return loaded
