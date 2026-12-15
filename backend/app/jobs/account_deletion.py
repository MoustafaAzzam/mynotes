"""Carry out account deletion requests (T130; research R11; FR-PROFILE-06; Art. III.12;
data-model "app.account_deletion_requests", "State transitions"; backend-spec §10).

A request advances `requested → storage_purged → auth_deleted → completed`:

1. **requested**: list every object under `{user_id}/` in both buckets, delete them, and list
   again to confirm nothing is left (service key; every path is re-checked to be inside the
   user's own folder first, and one bad path stops the step before anything is deleted).
2. **storage_purged**: delete the auth user through the Auth admin API. The app rows (profile,
   notes, tags, attachments) go with it by ON DELETE CASCADE.
3. **auth_deleted**: a final sweep of both buckets, once `final_sweep_delay` has passed. Storage
   checks only a token's signature and expiry, not whether its user still exists, so a token
   issued before step 2 could still upload an avatar until it expires; the sweep waits that
   long (the default is the 1 h token lifetime plus a margin) and removes anything new.
4. **completed**: only the user id, state and timestamps remain.

Each step is idempotent, and its outcome is committed with an audit event in one short
transaction, so a crash between the outside call and the commit only repeats the step. A
failure records a short code, counts the attempt, and backs off (1 min doubling, at most 6 h);
the count starts again when the request advances. Alerts (error level, `alert=true`) fire from
the tenth attempt, or at once for failures that are about the setup. One run holds an advisory
lock, so overlapping cron runs never work on the same request.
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
from app.jobs.auth_admin import AuthAdminError
from app.jobs.cleanup import ALERT_AFTER_ATTEMPTS, MAX_BACKOFF, backoff_delay, is_safe_path

log = get_logger("app.jobs.account_deletion")

ACTOR = "job:account_deletion"
BUCKETS = ("note-attachments", "profile-avatars")
DEFAULT_BATCH = 20
# Access tokens live 1 h (Supabase default); 5 min of margin for clock skew and the API leeway.
DEFAULT_FINAL_SWEEP_DELAY = timedelta(minutes=65)
# Failures about the setup, not one request (wrong key, missing bucket, wrong base URL): every
# request needing that service would fail the same way, so after the first one those requests
# wait, keeping their attempts and backoff, while steps needing the other service still run
# (as the cleanup drain, US4 review round 7; US6 review rounds 1 and 2).
SETUP_FAILURES = frozenset(
    {
        "STORAGE_AUTH",
        "STORAGE_NO_BUCKET",
        "STORAGE_UNEXPECTED_404",
        "AUTH_FORBIDDEN",
        "AUTH_UNEXPECTED_404",
    }
)
ALERT_AT_ONCE = SETUP_FAILURES | {"UNSAFE_PATH", "STORAGE_LIST_TOO_DEEP"}

# Which service each step needs. After a setup failure only the steps that need the broken
# service wait; the others still run (US6 review round 2).
_STEP_SERVICE = {"requested": "storage", "storage_purged": "auth", "auth_deleted": "storage"}


def _service_of(code: str) -> str:
    return "auth" if code.startswith("AUTH_") else "storage"


_LOCK = text(
    "select pg_try_advisory_xact_lock(hashtextextended('app.jobs:advance_account_deletions', 0))"
)
_DUE_SQL = (
    "select user_id, status, attempt_count from app.account_deletion_requests"
    " where status <> 'completed' and next_attempt_at <= now(){users}"
    " order by next_attempt_at, user_id limit :limit"
)
# Tests pass `only_users` (the local database is shared with other accounts, US5 review).
_DUE = text(_DUE_SQL.format(users=""))
_DUE_FOR_USERS = text(_DUE_SQL.format(users=" and user_id = any(cast(:users as uuid[]))"))
# Advance only from the expected state, so a step is never recorded twice.
_ADVANCE = text(
    "update app.account_deletion_requests"
    " set status = :to, attempt_count = 0, last_error_code = null,"
    " next_attempt_at = now() + :wait,"
    " completed_at = case when :to = 'completed' then now() else null end"
    " where user_id = :user_id and status = :from returning user_id"
)
_FAILED = text(
    "update app.account_deletion_requests"
    " set attempt_count = :attempts, last_error_code = :code, next_attempt_at = now() + :wait"
    " where user_id = :user_id and status = :from"
)
_AUDIT = text(
    "insert into app.audit_events (actor, action, subject_user_id, metadata)"
    " values (:actor, :action, :user_id, cast(:metadata as jsonb))"
)
_KEEPALIVE = text("select 1")

_NEXT = {
    "requested": "storage_purged",
    "storage_purged": "auth_deleted",
    "auth_deleted": "completed",
}
_AUDIT_ACTION = {
    "storage_purged": "account.storage_purged",
    "auth_deleted": "auth.user_deleted",
    "completed": "account.deletion_completed",
}


class AccountStorage(Protocol):
    async def list_objects(self, bucket: str, prefix: str) -> list[str]: ...

    async def delete_objects(self, bucket: str, paths: list[str]) -> None: ...


class UserDeleter(Protocol):
    async def delete_user(self, user_id: uuid.UUID) -> None: ...


class _StepFailed(Exception):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass
class AdvanceResult:
    ran: bool = False  # False: another run holds the lock
    processed: int = 0  # requests worked on
    completed: int = 0
    failed: int = 0
    skipped: int = 0  # waiting because a service they need is broken (nothing tried)


async def _purge(storage: AccountStorage, user_id: uuid.UUID) -> int:
    """Delete every object under the user's folders; the number of objects deleted."""
    prefix = f"{user_id}/"
    deleted = 0
    for bucket in BUCKETS:
        paths = await storage.list_objects(bucket, prefix)
        if not all(is_safe_path(user_id, p) for p in paths):
            raise _StepFailed("UNSAFE_PATH")
        if paths:
            await storage.delete_objects(bucket, paths)
            if await storage.list_objects(bucket, prefix):
                raise _StepFailed("STORAGE_NOT_EMPTY")
        deleted += len(paths)
    return deleted


async def _record(
    engine: AsyncEngine,
    user_id: uuid.UUID,
    current: str,
    wait: timedelta,
    metadata: dict[str, Any],
) -> bool:
    """Advance one step and audit it, together. False if the request had moved on already."""
    to = _NEXT[current]
    async with engine.begin() as conn:
        moved = await conn.execute(
            _ADVANCE, {"to": to, "from": current, "user_id": user_id, "wait": wait}
        )
        if moved.first() is None:
            return False
        await conn.execute(
            _AUDIT,
            {
                "actor": ACTOR,
                "action": _AUDIT_ACTION[to],
                "user_id": user_id,
                "metadata": json.dumps(metadata),
            },
        )
    return True


async def _fail(
    engine: AsyncEngine, user_id: uuid.UUID, current: str, attempts: int, code: str
) -> None:
    wait = MAX_BACKOFF if code == "UNSAFE_PATH" else backoff_delay(attempts)
    async with engine.begin() as conn:
        await conn.execute(
            _FAILED,
            {"attempts": attempts, "code": code, "wait": wait, "user_id": user_id, "from": current},
        )
    fields = {"user_id": str(user_id), "step": current, "attempts": attempts, "code": code}
    if attempts >= ALERT_AFTER_ATTEMPTS or code in ALERT_AT_ONCE:
        log.error("account_deletion_failing", alert=True, **fields)
    else:
        log.warning("account_deletion_failed", **fields)


async def _process(
    engine: AsyncEngine,
    storage: AccountStorage,
    auth: UserDeleter,
    request: Row[Any],
    final_sweep_delay: timedelta,
    broken: Collection[str] = frozenset(),
) -> str:
    """Advance one request as far as it may go now: 'completed', 'waiting', the failure code,
    or 'skipped' (its first step needs a service in `broken`; nothing was tried)."""
    user_id: uuid.UUID = request.user_id
    current: str = request.status
    attempts = request.attempt_count + 1
    while current != "completed":
        if _STEP_SERVICE[current] in broken:
            return "skipped" if current == request.status else "waiting"
        try:
            if current == "requested":
                metadata: dict[str, Any] = {"objects_deleted": await _purge(storage, user_id)}
                wait = timedelta(0)
            elif current == "storage_purged":
                await auth.delete_user(user_id)
                metadata, wait = {}, final_sweep_delay
            else:  # auth_deleted: the final sweep
                metadata = {"objects_deleted": await _purge(storage, user_id)}
                wait = timedelta(0)
        except (StorageError, AuthAdminError, _StepFailed) as exc:
            code = exc.code
        except Exception as exc:  # anything else: this request backs off, the others still run
            log.warning(
                "account_deletion_unexpected_error", user_id=str(user_id), error=type(exc).__name__
            )
            code = "UNEXPECTED"
        else:
            if not await _record(engine, user_id, current, wait, metadata):
                return "waiting"  # another worker moved it; nothing more to do here
            current, attempts = _NEXT[current], 1
            if current == "auth_deleted" and wait > timedelta(0):
                return "waiting"  # the final sweep runs once old tokens have expired
            continue
        await _fail(engine, user_id, current, attempts, code)
        return code
    return "completed"


async def advance_account_deletions(
    engine: AsyncEngine,
    storage: AccountStorage,
    auth: UserDeleter,
    *,
    batch_size: int = DEFAULT_BATCH,
    final_sweep_delay: timedelta = DEFAULT_FINAL_SWEEP_DELAY,
    only_users: Collection[uuid.UUID] | None = None,
) -> AdvanceResult:
    """Work on up to `batch_size` due requests; see the module docstring. `only_users` (tests
    only) limits the run to those users' requests."""
    result = AdvanceResult()
    params: dict[str, object] = {} if only_users is None else {"users": list(only_users)}
    query = _DUE if only_users is None else _DUE_FOR_USERS
    started = time.monotonic()
    async with engine.connect() as lock_conn, lock_conn.begin():
        if not (await lock_conn.execute(_LOCK)).scalar_one():
            log.info("account_deletion_skipped_locked")
            return result
        result.ran = True
        async with engine.begin() as conn:
            requests = (await conn.execute(query, {"limit": batch_size, **params})).all()
        broken: set[str] = set()
        for index, request in enumerate(requests):
            # As in the cleanup drain: fails (and stops the run) if the lock's connection ended.
            await lock_conn.execute(_KEEPALIVE)
            outcome = await _process(engine, storage, auth, request, final_sweep_delay, broken)
            if outcome == "skipped":
                result.skipped += 1
                continue
            result.processed += 1
            if outcome == "completed":
                result.completed += 1
            elif outcome != "waiting":
                result.failed += 1
                if outcome in SETUP_FAILURES:
                    broken.add(_service_of(outcome))
                    log.warning("account_deletion_service_broken", code=outcome)
                    if broken >= {"storage", "auth"}:
                        result.skipped += len(requests) - index - 1  # left waiting (round 4)
                        break
    log.info(
        "account_deletion_run",
        processed=result.processed,
        completed=result.completed,
        failed=result.failed,
        skipped=result.skipped,
        duration_ms=round((time.monotonic() - started) * 1000, 1),
    )
    return result
