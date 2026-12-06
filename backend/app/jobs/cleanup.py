"""Drain the Storage cleanup outbox (T104; research R10 / ADR-0004, R19).

One run takes a transaction-level advisory lock, so overlapping cron runs never process the
same jobs: a second run finds the lock taken and does nothing. Each due job is re-checked
(the object must be the owner's exact object, under `{user_id}/`), then that one path is
deleted through Storage with the secret key. An object that is already gone counts as done.
A failure records a short code, backs off (1 min doubling, at most 6 h) and, from the tenth
attempt, logs at error level with `alert=true` so log alerts can page.

Deleting in Storage and marking the job in Postgres are not one transaction (Art. IV.13): if
the run dies in between, the job is still pending and the next run deletes again, which is
then a no-op ("already gone").
"""

from __future__ import annotations

import json
import time
import uuid
from dataclasses import dataclass
from datetime import timedelta
from typing import Protocol

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core.logging import get_logger
from app.integrations.supabase.storage import StorageError

log = get_logger("app.jobs.cleanup")

ACTOR = "job:cleanup"
ALERT_AFTER_ATTEMPTS = 10
MAX_BACKOFF = timedelta(hours=6)
DEFAULT_BATCH = 100

_LOCK = text("select pg_try_advisory_xact_lock(hashtextextended('app.jobs:drain_cleanup', 0))")
_DUE = text(
    "select id, user_id, bucket_id, object_path, reason, attempt_count"
    " from app.storage_cleanup_jobs"
    " where status = 'pending' and next_attempt_at <= now()"
    " order by next_attempt_at, id limit :limit for update skip locked"
)
_DONE = text(
    "update app.storage_cleanup_jobs set status = 'completed', completed_at = now(),"
    " attempt_count = attempt_count + 1, last_error_code = null where id = :id"
)
_FAILED = text(
    "update app.storage_cleanup_jobs set attempt_count = :attempts,"
    " last_error_code = :code, next_attempt_at = now() + :wait where id = :id"
)
_AUDIT = text(
    "insert into app.audit_events (actor, action, subject_user_id, metadata)"
    " values (:actor, 'storage.object_deleted', :user_id, cast(:metadata as jsonb))"
)
_OLDEST = text(
    "select extract(epoch from now() - min(created_at))"
    " from app.storage_cleanup_jobs where status = 'pending'"
)


class ObjectDeleter(Protocol):
    async def delete_object(self, bucket: str, path: str) -> bool: ...


@dataclass
class DrainResult:
    ran: bool = False  # False: another run holds the lock
    processed: int = 0
    deleted: int = 0
    already_gone: int = 0
    failed: int = 0
    oldest_pending_age_s: float | None = None


def backoff_delay(attempts: int) -> timedelta:
    """Wait before the next try after `attempts` failures: 1 min, doubling, at most 6 h."""
    if attempts >= 20:  # 2**19 minutes is far past the cap; avoid huge numbers
        return MAX_BACKOFF
    return min(timedelta(minutes=2 ** max(attempts - 1, 0)), MAX_BACKOFF)


def is_safe_path(user_id: uuid.UUID, path: str) -> bool:
    """The path names one object inside the owner's own folder, and nothing else."""
    prefix = f"{user_id}/"
    if not path.startswith(prefix) or "\\" in path or "\x00" in path:
        return False
    parts = path[len(prefix) :].split("/")
    return all(part not in ("", ".", "..") for part in parts)


async def _fail(
    conn: AsyncConnection, job_id: uuid.UUID, attempts: int, code: str, bucket: str
) -> None:
    wait = MAX_BACKOFF if code == "UNSAFE_PATH" else backoff_delay(attempts)
    await conn.execute(_FAILED, {"id": job_id, "attempts": attempts, "code": code, "wait": wait})
    fields = {"job_id": str(job_id), "bucket": bucket, "attempts": attempts, "code": code}
    if attempts >= ALERT_AFTER_ATTEMPTS or code == "UNSAFE_PATH":
        log.error("cleanup_job_failing", alert=True, **fields)
    else:
        log.warning("cleanup_job_failed", **fields)


async def drain_cleanup_jobs(
    engine: AsyncEngine, storage: ObjectDeleter, *, batch_size: int = DEFAULT_BATCH
) -> DrainResult:
    """Process up to `batch_size` due jobs; see the module docstring."""
    result = DrainResult()
    started = time.monotonic()
    async with engine.begin() as conn:
        if not (await conn.execute(_LOCK)).scalar_one():
            log.info("cleanup_skipped_locked")
            return result
        result.ran = True
        jobs = (await conn.execute(_DUE, {"limit": batch_size})).all()
        for job in jobs:
            result.processed += 1
            attempts = job.attempt_count + 1
            if not is_safe_path(job.user_id, job.object_path):
                result.failed += 1
                await _fail(conn, job.id, attempts, "UNSAFE_PATH", job.bucket_id)
                continue
            try:
                existed = await storage.delete_object(job.bucket_id, job.object_path)
            except StorageError as exc:
                result.failed += 1
                await _fail(conn, job.id, attempts, exc.code, job.bucket_id)
                continue
            if existed:
                result.deleted += 1
            else:
                result.already_gone += 1
            await conn.execute(_DONE, {"id": job.id})
            # Non-sensitive only: never the object path, which holds the file name.
            metadata = json.dumps(
                {
                    "bucket": job.bucket_id,
                    "job_id": str(job.id),
                    "reason": job.reason,
                    "already_gone": not existed,
                }
            )
            await conn.execute(
                _AUDIT, {"actor": ACTOR, "user_id": job.user_id, "metadata": metadata}
            )
        oldest = (await conn.execute(_OLDEST)).scalar_one()
        result.oldest_pending_age_s = None if oldest is None else float(oldest)
    log.info(
        "cleanup_run",
        processed=result.processed,
        deleted=result.deleted,
        already_gone=result.already_gone,
        failed=result.failed,
        oldest_pending_age_s=result.oldest_pending_age_s,
        duration_ms=round((time.monotonic() - started) * 1000, 1),
    )
    return result
