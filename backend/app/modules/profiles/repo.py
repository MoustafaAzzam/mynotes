"""SQL for app.profiles and app.account_deletion_requests (T128).

Every statement runs in a user transaction, so RLS limits it to the caller's own rows; the id
conditions repeat that on purpose. Changing `avatar_path` queues the old object for cleanup
(trigger `app.enqueue_avatar_cleanup`), so no function here touches Storage.
"""

from __future__ import annotations

import json
import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import Row, text
from sqlalchemy.ext.asyncio import AsyncConnection

_COLUMNS = "id, display_name, avatar_path, created_at"

# Self-heal (data-model "app.profiles", database-spec §5): if the auth trigger did not create
# the row, create it now. A no-op when it exists.
_ENSURE = text("insert into app.profiles (id) values (:id) on conflict (id) do nothing")
_GET = text(f"select {_COLUMNS} from app.profiles where id = :id")  # noqa: S608
_SET_NAME = text(
    f"update app.profiles set display_name = :name where id = :id returning {_COLUMNS}"  # noqa: S608
)
_SET_AVATAR = text(
    f"update app.profiles set avatar_path = :path where id = :id returning {_COLUMNS}"  # noqa: S608
)
_RESERVE_AVATAR = text("select app.reserve_avatar_upload(:path)")

_REQUEST_DELETION = text(
    "insert into app.account_deletion_requests (user_id) values (:id)"
    " on conflict (user_id) do nothing returning requested_at"
)
_REQUESTED_AT = text("select requested_at from app.account_deletion_requests where user_id = :id")
_DELETION_REQUESTED = text(
    "select exists (select 1 from app.account_deletion_requests where user_id = :id)"
)
_AVATAR_PATH = text("select avatar_path from app.profiles where id = :id")
_AUDIT = text(
    "insert into app.audit_events (actor, action, subject_user_id, metadata)"
    " values (:actor, :action, :id, cast(:metadata as jsonb))"
)


async def ensure_and_get(conn: AsyncConnection, user_id: uuid.UUID) -> Row[Any]:
    await conn.execute(_ENSURE, {"id": user_id})
    return (await conn.execute(_GET, {"id": user_id})).one()


async def avatar_path(conn: AsyncConnection, user_id: uuid.UUID) -> str | None:
    """Read only: the current avatar path (None without a profile row)."""
    return (await conn.execute(_AVATAR_PATH, {"id": user_id})).scalar_one_or_none()


async def set_display_name(conn: AsyncConnection, user_id: uuid.UUID, name: str | None) -> Row[Any]:
    await conn.execute(_ENSURE, {"id": user_id})
    return (await conn.execute(_SET_NAME, {"id": user_id, "name": name})).one()


async def set_avatar_path(conn: AsyncConnection, user_id: uuid.UUID, path: str | None) -> Row[Any]:
    await conn.execute(_ENSURE, {"id": user_id})
    return (await conn.execute(_SET_AVATAR, {"id": user_id, "path": path})).one()


async def reserve_avatar_upload(conn: AsyncConnection, path: str) -> None:
    await conn.execute(_RESERVE_AVATAR, {"path": path})


async def request_deletion(conn: AsyncConnection, user_id: uuid.UUID) -> tuple[datetime, bool]:
    """(requested_at, created now?). A repeated request keeps the first one's time."""
    created = (await conn.execute(_REQUEST_DELETION, {"id": user_id})).scalar_one_or_none()
    if created is not None:
        return created, True
    existing: datetime = (await conn.execute(_REQUESTED_AT, {"id": user_id})).scalar_one()
    return existing, False


async def deletion_requested(conn: AsyncConnection, user_id: uuid.UUID) -> bool:
    return bool((await conn.execute(_DELETION_REQUESTED, {"id": user_id})).scalar_one())


async def audit(
    conn: AsyncConnection, user_id: uuid.UUID, action: str, metadata: dict[str, Any]
) -> None:
    await conn.execute(
        _AUDIT,
        {
            "actor": f"user:{user_id}",
            "action": action,
            "id": user_id,
            "metadata": json.dumps(metadata),
        },
    )
