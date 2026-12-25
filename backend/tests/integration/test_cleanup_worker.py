"""T098 — the Storage cleanup worker drains `app.storage_cleanup_jobs` (research R10 / ADR-0004,
R19; data-model "app.storage_cleanup_jobs", "app.audit_events").

Runs against the local database through the privileged service connection, with a fake
Storage client so every answer (gone, or an error) is under the test's control.
"""

from __future__ import annotations

import asyncio
import os
import uuid
from collections.abc import AsyncIterator, Awaitable
from datetime import timedelta
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncEngine
from structlog.testing import capture_logs

from app.integrations.supabase.storage import StorageError
from app.jobs import cleanup
from app.jobs.cleanup import DrainResult, backoff_delay, drain_cleanup_jobs, is_safe_path
from app.jobs.service_db import create_service_engine
from tests.integration.conftest import USER_A, USER_B

pytestmark = pytest.mark.integration

LOCAL_OWNER_URL = "postgresql+asyncpg://postgres:postgres@127.0.0.1:54322/postgres"
BUCKET = "note-attachments"


class FakeStorage:
    """Per path: the object ends up gone (the default), or the given exception is raised."""

    def __init__(self, answers: dict[str, BaseException] | None = None, delay: float = 0):
        self.answers = answers or {}
        self.delay = delay
        self.calls: list[tuple[str, str]] = []

    async def delete_object(self, bucket: str, path: str) -> None:
        self.calls.append((bucket, path))
        if self.delay:
            await asyncio.sleep(self.delay)
        answer = self.answers.get(path)
        if answer is not None:
            raise answer


async def _reset(engine: AsyncEngine) -> None:
    """Remove the test users' jobs and audit rows. The local database is shared with E2E
    accounts, whose rows are left alone."""
    users = {"a": USER_A, "b": USER_B}
    async with engine.begin() as conn:
        await conn.execute(
            text("delete from app.storage_cleanup_jobs where user_id in (:a, :b)"), users
        )
        await conn.execute(
            text(
                "delete from app.audit_events"
                " where actor = 'job:cleanup' and subject_user_id in (:a, :b)"
            ),
            users,
        )


def _drain(engine: AsyncEngine, storage: Any, **options: Any) -> Awaitable[DrainResult]:
    """The worker, limited to the test users: other accounts' jobs in the shared local
    database are never taken, so a fake Storage can't mark them done (US5 review round 5)."""
    return drain_cleanup_jobs(engine, storage, only_users=(USER_A, USER_B), **options)


@pytest.fixture
async def service_engine() -> AsyncIterator[AsyncEngine]:
    url = os.environ.get("SERVICE_DATABASE_URL", LOCAL_OWNER_URL)
    if make_url(url).host not in {"127.0.0.1", "localhost"}:
        pytest.fail("worker tests must run against the local database only")
    eng = create_service_engine(url)
    await _reset(eng)
    try:
        yield eng
    finally:
        await _reset(eng)
        await eng.dispose()


async def _job(
    engine: AsyncEngine,
    user_id: uuid.UUID,
    path: str,
    *,
    attempts: int = 0,
    due_in: timedelta = timedelta(0),
) -> uuid.UUID:
    async with engine.begin() as conn:
        job_id: uuid.UUID = (
            await conn.execute(
                text(
                    "insert into app.storage_cleanup_jobs"
                    " (user_id, bucket_id, object_path, reason, attempt_count, next_attempt_at)"
                    " values (:u, :b, :p, 'attachment_deleted', :n, now() + :due)"
                    " returning id"
                ),
                {"u": user_id, "b": BUCKET, "p": path, "n": attempts, "due": due_in},
            )
        ).scalar_one()
    return job_id


async def _row(engine: AsyncEngine, job_id: uuid.UUID) -> dict[str, object]:
    async with engine.connect() as conn:
        row = (
            await conn.execute(
                text(
                    "select status, attempt_count, last_error_code, completed_at,"
                    " extract(epoch from next_attempt_at - now()) as wait_s"
                    " from app.storage_cleanup_jobs where id = :id"
                ),
                {"id": job_id},
            )
        ).one()
    return dict(row._mapping)


def test_backoff_doubles_from_one_minute_up_to_six_hours() -> None:
    assert backoff_delay(1) == timedelta(minutes=1)
    assert backoff_delay(2) == timedelta(minutes=2)
    assert backoff_delay(5) == timedelta(minutes=16)
    assert backoff_delay(9) == timedelta(hours=4, minutes=16)
    assert backoff_delay(10) == timedelta(hours=6)
    assert backoff_delay(500) == timedelta(hours=6)


def test_safe_path_is_the_owners_exact_object() -> None:
    a = str(USER_A)
    assert is_safe_path(USER_A, f"{a}/f1/report.pdf")
    assert not is_safe_path(USER_A, f"{USER_B}/f1/report.pdf")
    assert not is_safe_path(USER_A, f"{a}/../{USER_B}/x")
    assert not is_safe_path(USER_A, f"{a}//x")
    assert not is_safe_path(USER_A, f"{a}/")
    assert not is_safe_path(USER_A, f"{a}/f1/")  # a folder, not an object
    assert not is_safe_path(USER_A, f"{a}/f1/x\\..\\y")


async def test_drains_due_jobs_and_audits_each_deletion(service_engine: AsyncEngine) -> None:
    a, b = str(USER_A), str(USER_B)
    first = await _job(service_engine, USER_A, f"{a}/f1/one.png")
    second = await _job(service_engine, USER_B, f"{b}/f2/two.pdf")
    later = await _job(service_engine, USER_A, f"{a}/f3/later.txt", due_in=timedelta(hours=1))
    storage = FakeStorage()

    result = await _drain(service_engine, storage)

    assert result.ran
    assert (result.processed, result.completed, result.failed) == (2, 2, 0)
    assert sorted(storage.calls) == sorted(
        [(BUCKET, f"{a}/f1/one.png"), (BUCKET, f"{b}/f2/two.pdf")]
    )
    for job_id in (first, second):
        row = await _row(service_engine, job_id)
        assert row["status"] == "completed"
        assert row["completed_at"] is not None
        assert row["attempt_count"] == 1
        assert row["last_error_code"] is None
    assert (await _row(service_engine, later))["status"] == "pending"
    assert result.oldest_pending_age_s is not None  # the not-yet-due job is still waiting

    async with service_engine.connect() as conn:
        events = (
            await conn.execute(
                text(
                    "select action, subject_user_id, metadata from app.audit_events"
                    " where actor = 'job:cleanup' and subject_user_id in (:a, :b)"
                    " order by id"
                ),
                {"a": USER_A, "b": USER_B},
            )
        ).all()
    assert {e.subject_user_id for e in events} == {USER_A, USER_B}
    assert {e.action for e in events} == {"storage.object_deleted"}
    for e in events:
        assert e.metadata["bucket"] == BUCKET
        assert "object_path" not in e.metadata  # file names never reach the audit trail
        assert "already_gone" not in e.metadata  # not knowable after retries (US4 review)

    # A second run finds nothing due.
    again = await _drain(service_engine, storage)
    assert again.processed == 0
    assert len(storage.calls) == 2


async def test_a_failure_backs_off_and_records_only_a_code(service_engine: AsyncEngine) -> None:
    path = f"{USER_A}/f1/flaky.png"
    job_id = await _job(service_engine, USER_A, path)
    error = StorageError("STORAGE_5XX", "upstream said: secret internal detail")
    result = await _drain(service_engine, FakeStorage({path: error}))

    assert (result.processed, result.failed) == (1, 1)
    row = await _row(service_engine, job_id)
    assert row["status"] == "pending"
    assert row["attempt_count"] == 1
    assert row["last_error_code"] == "STORAGE_5XX"  # the code only, never the message
    assert 50 <= float(str(row["wait_s"])) <= 70  # first retry after about one minute


async def test_the_tenth_failure_raises_an_alert_and_waits_six_hours(
    service_engine: AsyncEngine,
) -> None:
    path = f"{USER_A}/f1/stuck.png"
    job_id = await _job(service_engine, USER_A, path, attempts=9)
    with capture_logs() as logs:
        await _drain(service_engine, FakeStorage({path: StorageError("STORAGE_TIMEOUT", "slow")}))
    row = await _row(service_engine, job_id)
    assert row["attempt_count"] == 10
    assert row["last_error_code"] == "STORAGE_TIMEOUT"
    assert float(str(row["wait_s"])) > 5.9 * 3600
    alerts = [log for log in logs if log.get("alert") is True]
    assert len(alerts) == 1
    assert alerts[0]["log_level"] == "error"
    assert alerts[0]["job_id"] == str(job_id)
    assert path not in str(alerts[0])  # no object path (file name) in logs


async def test_an_unsafe_path_is_never_deleted(service_engine: AsyncEngine) -> None:
    # Passes the table's prefix check, but escapes the owner's folder.
    sneaky = f"{USER_A}/../{USER_B}/f9/victim.png"
    job_id = await _job(service_engine, USER_A, sneaky)
    storage = FakeStorage()
    with capture_logs() as logs:
        result = await _drain(service_engine, storage)
    assert storage.calls == []
    assert (result.processed, result.failed) == (1, 1)
    row = await _row(service_engine, job_id)
    assert row["status"] == "pending"
    assert row["last_error_code"] == "UNSAFE_PATH"
    assert float(str(row["wait_s"])) > 5.9 * 3600  # parked, not retried every run
    assert any(log.get("alert") is True for log in logs)


async def test_a_batch_is_bounded(service_engine: AsyncEngine) -> None:
    for i in range(3):
        await _job(service_engine, USER_A, f"{USER_A}/f{i}/x.png")
    storage = FakeStorage()
    result = await _drain(service_engine, storage, batch_size=2)
    assert result.processed == 2
    assert len(storage.calls) == 2


async def test_two_concurrent_runs_never_process_a_job_twice(service_engine: AsyncEngine) -> None:
    paths = [f"{USER_A}/f{i}/x.png" for i in range(4)]
    for path in paths:
        await _job(service_engine, USER_A, path)
    storage = FakeStorage(delay=0.2)  # keeps the first run busy while the second starts
    # Two cron runs are two processes, each with its own connection pool.
    other_engine = create_service_engine(os.environ.get("SERVICE_DATABASE_URL", LOCAL_OWNER_URL))
    try:
        first, second = await asyncio.gather(
            _drain(service_engine, storage),
            _drain(other_engine, storage),
        )
    finally:
        await other_engine.dispose()

    assert sorted(path for _, path in storage.calls) == sorted(paths)  # each exactly once
    assert {first.ran, second.ran} == {True, False}  # the second found the lock taken
    assert first.processed + second.processed == 4


async def test_an_unexpected_error_fails_only_that_job(service_engine: AsyncEngine) -> None:
    """US4 review: one odd error (not a StorageError) must not undo or block the others."""
    paths = [f"{USER_A}/f{i}/x.png" for i in range(3)]
    ids = [await _job(service_engine, USER_A, path) for path in paths]
    storage = FakeStorage({paths[1]: RuntimeError("broken gzip body")})

    result = await _drain(service_engine, storage)

    assert (result.processed, result.completed, result.failed) == (3, 2, 1)
    assert (await _row(service_engine, ids[0]))["status"] == "completed"
    assert (await _row(service_engine, ids[2]))["status"] == "completed"
    stuck = await _row(service_engine, ids[1])
    assert (stuck["status"], stuck["attempt_count"]) == ("pending", 1)
    assert stuck["last_error_code"] == "UNEXPECTED"
    assert float(str(stuck["wait_s"])) > 50  # backs off instead of heading every next batch


async def test_work_done_before_a_crash_is_kept(service_engine: AsyncEngine) -> None:
    """US4 review: each job is committed on its own, so a run that dies keeps what it did."""
    paths = [f"{USER_A}/f{i}/x.png" for i in range(2)]
    ids = [await _job(service_engine, USER_A, path) for path in paths]
    storage = FakeStorage({paths[1]: asyncio.CancelledError()})  # the process is stopped

    with pytest.raises(asyncio.CancelledError):
        await _drain(service_engine, storage)

    assert (await _row(service_engine, ids[0]))["status"] == "completed"
    assert (await _row(service_engine, ids[1]))["status"] == "pending"
    async with service_engine.connect() as conn:
        audited = (
            await conn.execute(
                text(
                    "select count(*) from app.audit_events"
                    " where actor = 'job:cleanup' and metadata->>'job_id' = :id"
                ),
                {"id": str(ids[0])},
            )
        ).scalar_one()
    assert audited == 1
    # The lock went with the dead run: the next run can work.
    assert (await _drain(service_engine, FakeStorage())).ran


async def test_the_statement_timeout_is_set_per_transaction(service_engine: AsyncEngine) -> None:
    """US4 review round 2: not as a startup parameter, which poolers may reject."""
    async with service_engine.begin() as conn:
        assert (await conn.execute(text("show statement_timeout"))).scalar_one() == "1min"
        startup = (
            await conn.execute(
                text("select reset_val from pg_settings where name = 'statement_timeout'")
            )
        ).scalar_one()
    assert startup == "0"  # the server default, i.e. nothing came with the connection


@pytest.mark.parametrize("code", ["STORAGE_AUTH", "STORAGE_NO_BUCKET", "STORAGE_UNEXPECTED_404"])
async def test_a_setup_problem_alerts_on_the_first_failure(
    service_engine: AsyncEngine, code: str
) -> None:
    """US4 review round 5: a wrong key, bucket or address fails every job; page at once."""
    path = f"{USER_A}/f1/x.png"
    await _job(service_engine, USER_A, path)
    with capture_logs() as logs:
        await _drain(service_engine, FakeStorage({path: StorageError(code)}))
    alerts = [log for log in logs if log.get("alert") is True]
    assert len(alerts) == 1
    assert alerts[0]["code"] == code


async def test_a_setup_problem_stops_the_run_after_one_job(service_engine: AsyncEngine) -> None:
    """US4 review round 7: one alert, not one per job; the others keep their backoff."""
    paths = [f"{USER_A}/f{i}/x.png" for i in range(3)]
    ids = [await _job(service_engine, USER_A, path) for path in paths]
    storage = FakeStorage({path: StorageError("STORAGE_AUTH") for path in paths})
    with capture_logs() as logs:
        result = await _drain(service_engine, storage)
    assert (result.processed, result.failed) == (1, 1)
    assert len(storage.calls) == 1
    assert len([log for log in logs if log.get("alert") is True]) == 1
    for job_id in ids[1:]:
        row = await _row(service_engine, job_id)
        assert (row["attempt_count"], row["last_error_code"]) == (0, None)


async def test_a_run_limited_to_some_users_leaves_other_jobs_alone(
    service_engine: AsyncEngine,
) -> None:
    """The test-only `only_users` filter: another user's due job stays pending and untouched."""
    mine = await _job(service_engine, USER_A, f"{USER_A}/f1/mine.pdf")
    theirs = await _job(service_engine, USER_B, f"{USER_B}/f1/theirs.pdf")
    storage = FakeStorage()
    result = await drain_cleanup_jobs(service_engine, storage, only_users=[USER_A])
    assert result.processed == 1
    assert storage.calls == [(BUCKET, f"{USER_A}/f1/mine.pdf")]
    assert (await _row(service_engine, mine))["status"] == "completed"
    assert (await _row(service_engine, theirs))["status"] == "pending"
    assert (await _row(service_engine, theirs))["attempt_count"] == 0


async def test_the_production_queries_run_unfiltered(service_engine: AsyncEngine) -> None:
    """Production drains without `only_users` (review round 7). Run its two queries in a
    transaction that is rolled back, so other accounts' jobs are never touched."""
    job_id = await _job(service_engine, USER_A, f"{USER_A}/f1/unfiltered.pdf")
    async with service_engine.connect() as conn:
        tx = await conn.begin()
        due = (await conn.execute(cleanup._DUE, {"limit": 10_000})).all()
        oldest = (await conn.execute(cleanup._OLDEST)).scalar_one()
        await tx.rollback()
    assert job_id in {row.id for row in due}
    assert oldest is not None


async def test_the_current_avatar_is_never_deleted(service_engine: AsyncEngine) -> None:
    """US6: a new avatar's path is queued before its upload (the reservation). Once the profile
    uses it, the job completes without deleting it; any other avatar object is deleted."""
    current = f"{USER_A}/{uuid.uuid4()}/me.png"
    old = f"{USER_A}/{uuid.uuid4()}/old.png"
    async with service_engine.begin() as conn:
        await conn.execute(
            text("update app.profiles set avatar_path = :p where id = :u"),
            {"p": current, "u": USER_A},
        )
    try:
        jobs = []
        for path in (current, old):
            async with service_engine.begin() as conn:
                jobs.append(
                    (
                        await conn.execute(
                            text(
                                "insert into app.storage_cleanup_jobs"
                                " (user_id, bucket_id, object_path, reason)"
                                " values (:u, 'profile-avatars', :p, 'avatar_replaced')"
                                " returning id"
                            ),
                            {"u": USER_A, "p": path},
                        )
                    ).scalar_one()
                )
        storage = FakeStorage()
        result = await _drain(service_engine, storage)
        assert result.completed == 2
        assert storage.calls == [("profile-avatars", old)]
        for job_id in jobs:
            assert (await _row(service_engine, job_id))["status"] == "completed"
    finally:
        async with service_engine.begin() as conn:
            await conn.execute(
                text("update app.profiles set avatar_path = null where id = :u"), {"u": USER_A}
            )
            await conn.execute(
                text(
                    "delete from app.storage_cleanup_jobs"
                    " where bucket_id = 'profile-avatars' and user_id = :u"
                ),
                {"u": USER_A},
            )
