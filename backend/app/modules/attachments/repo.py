"""SQL for app.note_attachments (T117, T118; data-model "app.note_attachments").

Every statement runs in a user transaction, so RLS limits it to the caller's own rows; the
`user_id` conditions repeat that on purpose. Deleting a row queues its stored object for
cleanup (trigger `app.enqueue_attachment_cleanup`), so no function here touches Storage.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from sqlalchemy import Row, text
from sqlalchemy.ext.asyncio import AsyncConnection

_COLUMNS = (
    "id, object_path, original_filename, content_type, size_bytes, status, note_id, created_at"
)


@dataclass(frozen=True)
class NewAttachment:
    id: uuid.UUID
    object_path: str
    original_filename: str
    content_type: str
    size_bytes: int


_INSERT = text(
    "insert into app.note_attachments"  # noqa: S608 (fixed column list; values are bound)
    " (id, user_id, object_path, original_filename, content_type, size_bytes)"
    " values (:id, :user_id, :object_path, :original_filename, :content_type, :size_bytes)"
    f" returning {_COLUMNS}"
)
_GET = text(
    f"select {_COLUMNS} from app.note_attachments"  # noqa: S608
    " where id = :id and user_id = :user_id"
)
# Only a staged row may be discarded; an attached one is removed by saving its note without it.
_DISCARD = text(
    "with target as ("
    "  select id, status from app.note_attachments"
    "  where id = :id and user_id = :user_id for update"
    "), gone as ("
    "  delete from app.note_attachments a using target"
    "  where a.id = target.id and target.status = 'staged' returning a.id"
    ") select target.status, (select count(*) from gone) as deleted from target"
)


async def insert_staged(conn: AsyncConnection, user_id: uuid.UUID, new: NewAttachment) -> Row[Any]:
    params = {
        "id": new.id,
        "user_id": user_id,
        "object_path": new.object_path,
        "original_filename": new.original_filename,
        "content_type": new.content_type,
        "size_bytes": new.size_bytes,
    }
    return (await conn.execute(_INSERT, params)).one()


async def get(
    conn: AsyncConnection, user_id: uuid.UUID, attachment_id: uuid.UUID
) -> Row[Any] | None:
    return (await conn.execute(_GET, {"id": attachment_id, "user_id": user_id})).one_or_none()


async def discard_staged(
    conn: AsyncConnection, user_id: uuid.UUID, attachment_id: uuid.UUID
) -> str | None:
    """'discarded', 'attached' (not discarded), or None when there is no such row."""
    row = (await conn.execute(_DISCARD, {"id": attachment_id, "user_id": user_id})).one_or_none()
    if row is None:
        return None
    return "discarded" if row.deleted else "attached"


async def delete_by_id(conn: AsyncConnection, user_id: uuid.UUID, attachment_id: uuid.UUID) -> None:
    """Undo a staged insert after a failed upload."""
    await conn.execute(
        text("delete from app.note_attachments where id = :id and user_id = :user_id"),
        {"id": attachment_id, "user_id": user_id},
    )


# --- attaching on note save (T118) ------------------------------------------------------------

# Rows the save may use: the caller's staged rows that have not expired (the purge job may be
# about to delete an expired one), and rows already attached to this note. Locked, so a
# concurrent discard, purge or other save waits for this transaction.
_USABLE = text(
    "select id from app.note_attachments"
    " where user_id = :user_id and id = any(:ids)"
    "   and ((status = 'staged' and expires_at > now())"
    "        or (status = 'attached' and note_id = :note_id))"
    " for update"
)
_DETACH = text(
    "delete from app.note_attachments"
    " where user_id = :user_id and note_id = :note_id and status = 'attached'"
    "   and not (id = any(:ids))"
)
_ATTACH = text(
    "update app.note_attachments"
    " set status = 'attached', note_id = :note_id, expires_at = null"
    " where user_id = :user_id and id = any(:ids) and status = 'staged'"
)


async def usable_ids(
    conn: AsyncConnection,
    user_id: uuid.UUID,
    note_id: uuid.UUID | None,
    ids: Sequence[uuid.UUID],
) -> set[uuid.UUID]:
    if not ids:
        return set()
    params = {"user_id": user_id, "note_id": note_id, "ids": list(ids)}
    return {row.id for row in (await conn.execute(_USABLE, params)).all()}


async def set_for_note(
    conn: AsyncConnection, user_id: uuid.UUID, note_id: uuid.UUID, ids: Sequence[uuid.UUID]
) -> None:
    """Make the note's attachments exactly `ids` (already locked by `usable_ids`): attach the
    staged ones, delete the attached ones left out (their objects are queued for cleanup)."""
    params = {"user_id": user_id, "note_id": note_id, "ids": list(ids)}
    await conn.execute(_DETACH, params)
    if ids:
        await conn.execute(_ATTACH, params)
