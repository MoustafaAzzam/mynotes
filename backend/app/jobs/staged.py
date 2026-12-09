"""Remove staged uploads that were never saved with a note (T119; data-model "State
transitions"; database-spec §7 step 6).

A staged attachment expires 24 h after upload. This step deletes the expired rows in small
batches; the AFTER DELETE trigger queues each one's object in the same transaction, and the
cleanup step that runs next deletes the files. `skip locked` leaves alone any row a note save
is attaching right now (that save only accepts unexpired rows, so it will fail cleanly or
succeed before the row expires).
"""

from __future__ import annotations

import uuid
from collections.abc import Collection
from dataclasses import dataclass

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.logging import get_logger

log = get_logger("app.jobs.staged")

DEFAULT_BATCH = 200
MAX_BATCHES = 50  # at most 10 000 rows a run; the rest wait for the next run

_PURGE = text(
    "delete from app.note_attachments where id in ("
    "  select id from app.note_attachments"
    "  where status = 'staged' and expires_at < now()"
    "  and (cast(:users as uuid[]) is null or user_id = any(cast(:users as uuid[])))"
    "  order by expires_at limit :batch for update skip locked"
    ")"
)


@dataclass(frozen=True)
class PurgeResult:
    purged: int
    more_left: bool


async def purge_expired_staged(
    engine: AsyncEngine,
    *,
    batch_size: int = DEFAULT_BATCH,
    max_batches: int = MAX_BATCHES,
    only_users: Collection[uuid.UUID] | None = None,
) -> PurgeResult:
    """`only_users` (tests only) limits the purge to those users' rows: tests share the local
    database with other accounts (US5 review round 6)."""
    users = None if only_users is None else list(only_users)
    purged = 0
    for _ in range(max_batches):
        async with engine.begin() as conn:  # one transaction per batch
            deleted = (await conn.execute(_PURGE, {"batch": batch_size, "users": users})).rowcount
        purged += deleted
        if deleted < batch_size:
            log.info("purge_expired_staged", purged=purged, more_left=False)
            return PurgeResult(purged=purged, more_left=False)
    log.warning("purge_expired_staged", purged=purged, more_left=True)
    return PurgeResult(purged=purged, more_left=True)
