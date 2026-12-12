"""Drain the Storage cleanup outbox (T104; research R10 / ADR-0004, R19).

One run holds an advisory lock for its whole length, so overlapping cron runs never process
the same jobs: a second run finds the lock taken and does nothing. The lock lives in a
transaction kept open on its own connection (pooler-safe, unlike a session lock); the jobs
themselves are handled on another connection.

Each due job is re-checked (the object must be the owner's exact object, under `{user_id}/`),
then that one path is deleted through Storage with the secret key, and the outcome is
committed at once in the job's own short transaction. So work already done is kept when a
later job fails or the process dies. An object that is already missing counts as done: the
goal is that it no longer exists, and whether this run or an earlier attempt removed it cannot
be known reliably (a lost answer, a crash), so it isn't recorded (US4 review). A failure,
including an unexpected one (code `UNEXPECTED`), records a short code, backs off (1 min
doubling, at most 6 h) and, from the tenth attempt, logs at error level with `alert=true` so
log alerts can page; the run goes on with the next job.

Deleting in Storage and marking the job in Postgres are not one transaction (Art. IV.13): if
the run dies in between, the job is still pending and the next run deletes again, which is
then a no-op.
"""

from __future__ import annotations

import json
import time
import uuid
from collections.abc import Collection
from dataclasses import dataclass
from datetime import timedelta
from typing import Any, Protocol

from sqlalchemy import Row, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.logging import get_logger
from app.integrations.supabase.storage import StorageError

log = get_logger("app.jobs.cleanup")

ACTOR = "job:cleanup"
ALERT_AFTER_ATTEMPTS = 10
# Failures that are about the setup, not one object (wrong key, missing bucket, wrong base URL)
# or that must never happen (an unsafe path): every job would fail, so page on the first one
# instead of after ~8.5 h of backoff (US4 review round 5).
SETUP_FAILURES = frozenset({"STORAGE_AUTH", "STORAGE_NO_BUCKET", "STORAGE_UNEXPECTED_404"})
ALERT_AT_ONCE = SETUP_FAILURES | {"UNSAFE_PATH"}
MAX_BACKOFF = timedelta(hours=6)
DEFAULT_BATCH = 100

_LOCK = text("select pg_try_advisory_xact_lock(hashtextextended('app.jobs:drain_cleanup', 0))")
_DUE_SQL = (
    "select id, user_id, bucket_id, object_path, reason, attempt_count"
    " from app.storage_cleanup_jobs"
    " where status = 'pending' and next_attempt_at <= now(){users}"
    " order by next_attempt_at, id limit :limit"
)
# Tests pass `only_users`: they share the local database with other accounts, whose jobs a
# test run must never take (US5 review rounds 5-7). Production runs the query without the
# filter; tests run the same query with it added.
_FOR_USERS = " and user_id = any(cast(:users as uuid[]))"
_DUE = text(_DUE_SQL.format(users=""))
_DUE_FOR_USERS = text(_DUE_SQL.format(users=_FOR_USERS))
# Both updates apply only to a job still pending, so a job is never finished twice.
_DONE = text(
    "update app.storage_cleanup_jobs set status = 'completed', completed_at = now(),"
    " attempt_count = attempt_count + 1, last_error_code = null"
    " where id = :id and status = 'pending' returning id"
)
_FAILED = text(
    "update app.storage_cleanup_jobs set attempt_count = :attempts,"
    " last_error_code = :code, next_attempt_at = now() + :wait"
    " where id = :id and status = 'pending'"
)
_AUDIT = text(
    "insert into app.audit_events (actor, action, subject_user_id, metadata)"
    " values (:actor, 'storage.object_deleted', :user_id, cast(:metadata as jsonb))"
)
_KEEPALIVE = text("select 1")
# A new avatar's path is queued before its upload (app.reserve_avatar_upload, US6), so it is
# removed even if the API dies before recording it. Once it is the profile's current avatar,
# that reservation must not delete it: it is completed without touching Storage.
_IS_CURRENT_AVATAR = text(
    "select exists (select 1 from app.profiles where id = :user_id and avatar_path = :path)"
)
_KEPT = text(
    "update app.storage_cleanup_jobs set status = 'completed', completed_at = now(),"
    " attempt_count = attempt_count + 1, last_error_code = null"
    " where id = :id and status = 'pending'"
)
_OLDEST_SQL = (
    "select extract(epoch from now() - min(created_at))"
    " from app.storage_cleanup_jobs where status = 'pending'{users}"
)
_OLDEST = text(_OLDEST_SQL.format(users=""))
_OLDEST_FOR_USERS = text(_OLDEST_SQL.format(users=_FOR_USERS))


class ObjectDeleter(Protocol):
    async def delete_object(self, bucket: str, path: str) -> None: ...


@dataclass
class DrainResult:
    ran: bool = False  # False: another run holds the lock
    processed: int = 0
    completed: int = 0  # the object no longer exists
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
    engine: AsyncEngine, job_id: uuid.UUID, attempts: int, code: str, bucket: str
) -> None:
    """Record a failed attempt in its own transaction and log it (alerting when it persists)."""
    wait = MAX_BACKOFF if code == "UNSAFE_PATH" else backoff_delay(attempts)
    async with engine.begin() as conn:
        await conn.execute(
            _FAILED, {"id": job_id, "attempts": attempts, "code": code, "wait": wait}
        )
    fields = {"job_id": str(job_id), "bucket": bucket, "attempts": attempts, "code": code}
    if attempts >= ALERT_AFTER_ATTEMPTS or code in ALERT_AT_ONCE:
        log.error("cleanup_job_failing", alert=True, **fields)
    else:
        log.warning("cleanup_job_failed", **fields)


async def _complete(engine: AsyncEngine, job: Row[Any]) -> None:
    """Mark the job done and audit it, together, in one short transaction."""
    # Non-sensitive only: never the object path, which holds the file name.
    metadata = json.dumps(
        {
            "bucket": job.bucket_id,
            "job_id": str(job.id),
            "reason": job.reason,
        }
    )
    async with engine.begin() as conn:
        if (await conn.execute(_DONE, {"id": job.id})).first() is not None:
            await conn.execute(
                _AUDIT, {"actor": ACTOR, "user_id": job.user_id, "metadata": metadata}
            )


async def _keep_current_avatar(engine: AsyncEngine, job: Row[Any]) -> bool:
    """True (and the job completed) when the object is the profile's current avatar."""
    async with engine.begin() as conn:
        params = {"user_id": job.user_id, "path": job.object_path}
        if not (await conn.execute(_IS_CURRENT_AVATAR, params)).scalar_one():
            return False
        await conn.execute(_KEPT, {"id": job.id})
    log.info("cleanup_job_kept_current_avatar", job_id=str(job.id))
    return True


async def _process(engine: AsyncEngine, storage: ObjectDeleter, job: Row[Any]) -> str | None:
    """One job, start to finish. None when the object is confirmed gone and recorded, else the
    failure code."""
    attempts = job.attempt_count + 1
    if not is_safe_path(job.user_id, job.object_path):
        await _fail(engine, job.id, attempts, "UNSAFE_PATH", job.bucket_id)
        return "UNSAFE_PATH"
    try:
        if job.bucket_id == "profile-avatars" and await _keep_current_avatar(engine, job):
            return None
        await storage.delete_object(job.bucket_id, job.object_path)
        await _complete(engine, job)
    except StorageError as exc:
        code = exc.code
    except Exception as exc:  # anything else: this job backs off, the others still run
        log.warning("cleanup_job_unexpected_error", job_id=str(job.id), error=type(exc).__name__)
        code = "UNEXPECTED"
    else:
        return None
    # If even this cannot be recorded (the database is down), the run stops here; every job
    # finished so far is already committed.
    await _fail(engine, job.id, attempts, code, job.bucket_id)
    return code


async def drain_cleanup_jobs(
    engine: AsyncEngine,
    storage: ObjectDeleter,
    *,
    batch_size: int = DEFAULT_BATCH,
    only_users: Collection[uuid.UUID] | None = None,
) -> DrainResult:
    """Process up to `batch_size` due jobs; see the module docstring. `only_users` (tests
    only) limits the run to those users' jobs."""
    result = DrainResult()
    params: dict[str, object] = {} if only_users is None else {"users": list(only_users)}
    due_query, oldest_query = (
        (_DUE, _OLDEST) if only_users is None else (_DUE_FOR_USERS, _OLDEST_FOR_USERS)
    )
    started = time.monotonic()
    # The lock's transaction stays open (and so the lock held) until the run ends.
    async with engine.connect() as lock_conn, lock_conn.begin():
        if not (await lock_conn.execute(_LOCK)).scalar_one():
            log.info("cleanup_skipped_locked")
            return result
        result.ran = True
        async with engine.begin() as conn:
            jobs = (await conn.execute(due_query, {"limit": batch_size, **params})).all()
        for job in jobs:
            # Touch the lock's connection before each job: it keeps an idle-in-transaction or
            # pooler idle limit from ending it unnoticed, and if it has been ended (so the lock
            # is gone and another run may start), this raises and the run stops here.
            await lock_conn.execute(_KEEPALIVE)
            result.processed += 1
            code = await _process(engine, storage, job)
            if code is None:
                result.completed += 1
                continue
            result.failed += 1
            if code in SETUP_FAILURES:
                # Every other job would fail the same way, so stop here. The one alert was
                # logged for this job; the others keep their attempts and backoff, so they run
                # as soon as the setup is fixed (US4 review round 7).
                log.warning("cleanup_run_stopped", code=code)
                break
        async with engine.connect() as conn:
            oldest = (await conn.execute(oldest_query, params)).scalar_one()
        result.oldest_pending_age_s = None if oldest is None else float(oldest)
    log.info(
        "cleanup_run",
        processed=result.processed,
        completed=result.completed,
        failed=result.failed,
        oldest_pending_age_s=result.oldest_pending_age_s,
        duration_ms=round((time.monotonic() - started) * 1000, 1),
    )
    return result
