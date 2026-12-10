"""Tags data access (T088). Runs inside the request's `user_tx` and filters on `user_id` too
(defence in depth, Art. III.2).
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from typing import Any

from sqlalchemy import Row, bindparam, text
from sqlalchemy.dialects.postgresql import ARRAY, UUID
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncConnection

from app.core.db_errors import sqlstate_of

_NOTE_COUNT = (
    "(select count(*) from app.note_tags nt"
    " where nt.tag_id = t.id and nt.user_id = t.user_id) as note_count"
)

_LIST = text(
    f"select t.id, t.name, t.created_at, {_NOTE_COUNT} from app.tags t"  # noqa: S608
    " where t.user_id = :user_id order by t.normalized_name, t.id limit :limit"
)
_COUNT = text("select count(*) from app.tags where user_id = :user_id")
# Serializes tag creation per user for the rest of the transaction, so two concurrent creates
# can't both pass the count check (US3 review).
_LOCK = text("select pg_advisory_xact_lock(hashtextextended('app.tags:' || :user_id, 0))")
# A name that collides with another of the user's tags inserts nothing (no exception, so the
# transaction stays usable): the service answers 409 DUPLICATE_TAG.
_INSERT = text(
    "insert into app.tags as t (user_id, name) values (:user_id, :name)"
    " on conflict (user_id, normalized_name) do nothing"
    " returning t.id, t.name, t.created_at, 0::bigint as note_count"
)
_EXISTS = text("select 1 from app.tags where id = :id and user_id = :user_id")
_RENAME = text(
    f"update app.tags t set name = :name where t.id = :id and t.user_id = :user_id"  # noqa: S608
    f" returning t.id, t.name, t.created_at, {_NOTE_COUNT}"
)
_DELETE = text("delete from app.tags where id = :id and user_id = :user_id returning id")
# `for key share` holds the tags until the saving transaction ends: a concurrent delete waits
# instead of removing a tag between this check and the note_tags insert (US3 review round 2).
# A rename waits too (`normalized_name` is in a unique index, so it is a key update); a save
# holds the lock only for its own short transaction.
_OWNED = text(
    "select id from app.tags where user_id = :user_id and id = any(:ids) order by id for key share"
).bindparams(bindparam("ids", type_=ARRAY(UUID(as_uuid=True))))


class DuplicateName(Exception):
    """Another of the user's tags already has this (normalized) name."""


async def list_tags(conn: AsyncConnection, user_id: uuid.UUID, limit: int) -> Sequence[Row[Any]]:
    return (await conn.execute(_LIST, {"user_id": user_id, "limit": limit})).all()


async def lock_for_create(conn: AsyncConnection, user_id: uuid.UUID) -> None:
    await conn.execute(_LOCK, {"user_id": str(user_id)})


async def count(conn: AsyncConnection, user_id: uuid.UUID) -> int:
    return int((await conn.execute(_COUNT, {"user_id": user_id})).scalar_one())


async def insert(conn: AsyncConnection, user_id: uuid.UUID, name: str) -> Row[Any] | None:
    """The new tag, or None when the name is taken."""
    return (await conn.execute(_INSERT, {"user_id": user_id, "name": name})).one_or_none()


async def exists(conn: AsyncConnection, user_id: uuid.UUID, tag_id: uuid.UUID) -> bool:
    return (await conn.execute(_EXISTS, {"id": tag_id, "user_id": user_id})).first() is not None


async def rename(
    conn: AsyncConnection, user_id: uuid.UUID, tag_id: uuid.UUID, name: str
) -> Row[Any] | None:
    """The renamed tag, or None when it doesn't exist for this user.

    Raises DuplicateName when the new name is taken. The unique index decides, so two racing
    renames can't both win. The failed statement aborts the transaction, which is fine: the
    request ends with the 409.
    """
    try:
        result = await conn.execute(_RENAME, {"id": tag_id, "user_id": user_id, "name": name})
    except IntegrityError as exc:
        if sqlstate_of(exc) == "23505":
            raise DuplicateName from exc
        raise
    return result.one_or_none()


async def delete(conn: AsyncConnection, user_id: uuid.UUID, tag_id: uuid.UUID) -> bool:
    """True if the tag existed for this user; its assignments go with it (FK cascade)."""
    row = (await conn.execute(_DELETE, {"id": tag_id, "user_id": user_id})).first()
    return row is not None


async def owned_ids(
    conn: AsyncConnection, user_id: uuid.UUID, ids: Sequence[uuid.UUID]
) -> set[uuid.UUID]:
    """The subset of `ids` that are this user's tags."""
    if not ids:
        return set()
    rows = (await conn.execute(_OWNED, {"user_id": user_id, "ids": list(ids)})).all()
    return {row.id for row in rows}
