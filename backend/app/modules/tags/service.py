"""Tags use cases (T088; FR-TAG-01, FR-TAG-04). Names are unique per user case-insensitively
(Latin) and as typed (Arabic); the database's unique index on `normalized_name` decides.
"""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import Row
from sqlalchemy.ext.asyncio import AsyncConnection

from app.core.exceptions import DuplicateTag, NotFound, ValidationAppError
from app.modules.tags import repo
from app.modules.tags.schemas import TAGS_PER_USER_MAX, Tag, TagList, TagWrite


def _tag(row: Row[Any]) -> Tag:
    return Tag(id=row.id, name=row.name, note_count=row.note_count, created_at=row.created_at)


async def list_tags(conn: AsyncConnection, user_id: uuid.UUID) -> TagList:
    rows = await repo.list_tags(conn, user_id, TAGS_PER_USER_MAX)
    return TagList(items=[_tag(r) for r in rows])


async def create_tag(conn: AsyncConnection, user_id: uuid.UUID, body: TagWrite) -> Tag:
    await repo.lock_for_create(conn, user_id)
    if await repo.count(conn, user_id) >= TAGS_PER_USER_MAX:
        raise ValidationAppError(
            [{"field": "name", "message": f"You can have at most {TAGS_PER_USER_MAX} tags."}]
        )
    row = await repo.insert(conn, user_id, body.name)
    if row is None:
        raise DuplicateTag()
    return _tag(row)


async def rename_tag(
    conn: AsyncConnection, user_id: uuid.UUID, tag_id: uuid.UUID, body: TagWrite
) -> Tag:
    # Existence first, so a tag that isn't yours is 404 even when the name is also taken.
    if not await repo.exists(conn, user_id, tag_id):
        raise NotFound()
    try:
        row = await repo.rename(conn, user_id, tag_id, body.name)
    except repo.DuplicateName:
        raise DuplicateTag() from None
    if row is None:
        raise NotFound()
    return _tag(row)


async def delete_tag(conn: AsyncConnection, user_id: uuid.UUID, tag_id: uuid.UUID) -> None:
    if not await repo.delete(conn, user_id, tag_id):
        raise NotFound()
