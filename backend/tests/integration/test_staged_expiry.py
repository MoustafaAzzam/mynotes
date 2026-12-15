"""T111 — expired staged uploads are purged and their files queued (data-model "State
transitions"; database-spec §7 step 6).

Only `staged` rows past `expires_at` go; unexpired staged rows and attached rows stay. Each
purged row queues exactly its object path, which the cleanup drain (tested elsewhere) deletes.
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncIterator

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.jobs import staged
from app.jobs.service_db import create_service_engine
from app.jobs.staged import purge_expired_staged
from tests.integration.conftest import USER_A, USER_B

pytestmark = [pytest.mark.integration]

OWNER_URL = "postgresql+asyncpg://postgres:postgres@127.0.0.1:54322/postgres"
DOC = '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"hi"}]}]}'


async def _reset(engine: AsyncEngine) -> None:
    async with engine.begin() as conn:
        await conn.execute(
            text("delete from app.notes where user_id in (:a, :b)"), {"a": USER_A, "b": USER_B}
        )
        await conn.execute(
            text("delete from app.note_attachments where user_id in (:a, :b)"),
            {"a": USER_A, "b": USER_B},
        )
        await conn.execute(
            text("delete from app.storage_cleanup_jobs where user_id in (:a, :b)"),
            {"a": USER_A, "b": USER_B},
        )


# Only the test users' rows: the local database is shared with E2E accounts, whose uploads a
# test run must not purge (US5 review round 6).
TEST_USERS = (USER_A, USER_B)


@pytest.fixture
async def owner() -> AsyncIterator[AsyncEngine]:
    eng = create_service_engine(OWNER_URL)
    await _reset(eng)
    yield eng
    await _reset(eng)
    await eng.dispose()


async def _attachment(
    engine: AsyncEngine, user_id: uuid.UUID, *, expired: bool, note_id: uuid.UUID | None = None
) -> str:
    attachment_id = uuid.uuid4()
    path = f"{user_id}/{attachment_id}/f.png"
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "insert into app.note_attachments"
                " (id, user_id, object_path, original_filename, content_type, size_bytes)"
                " values (:id, :u, :p, 'f.png', 'image/png', 10)"
            ),
            {"id": attachment_id, "u": user_id, "p": path},
        )
        if expired:
            await conn.execute(
                text(
                    "update app.note_attachments set expires_at = now() - interval '1 second'"
                    " where id = :id"
                ),
                {"id": attachment_id},
            )
        if note_id is not None:
            await conn.execute(
                text(
                    "update app.note_attachments"
                    " set status = 'attached', note_id = :n, expires_at = null where id = :id"
                ),
                {"n": note_id, "id": attachment_id},
            )
    return path


async def _note(engine: AsyncEngine, user_id: uuid.UUID) -> uuid.UUID:
    async with engine.begin() as conn:
        note_id: uuid.UUID = (
            await conn.execute(
                text(
                    "insert into app.notes (user_id, title, content, content_text)"
                    " values (:u, 'n', cast(:doc as jsonb), 'hi') returning id"
                ),
                {"u": user_id, "doc": DOC},
            )
        ).scalar_one()
    return note_id


async def _paths(engine: AsyncEngine, sql: str) -> set[str]:
    """Object paths from `sql`, limited to the test users A and B."""
    async with engine.connect() as conn:
        rows = await conn.execute(text(sql))
        return {r[0] for r in rows if r[0].split("/")[0] in {str(USER_A), str(USER_B)}}


async def test_purges_only_expired_staged_rows_and_queues_their_files(owner: AsyncEngine) -> None:
    expired_a = await _attachment(owner, USER_A, expired=True)
    expired_b = await _attachment(owner, USER_B, expired=True)
    fresh = await _attachment(owner, USER_A, expired=False)
    attached = await _attachment(owner, USER_A, expired=False, note_id=await _note(owner, USER_A))

    result = await purge_expired_staged(owner, only_users=TEST_USERS)

    assert result.purged == 2 and not result.more_left
    remaining = await _paths(owner, "select object_path from app.note_attachments")
    assert remaining == {fresh, attached}
    queued = await _paths(
        owner,
        "select object_path from app.storage_cleanup_jobs"
        " where status = 'pending' and reason = 'attachment_deleted'",
    )
    assert queued == {expired_a, expired_b}

    again = await purge_expired_staged(owner, only_users=TEST_USERS)
    assert again.purged == 0


async def test_works_in_batches_and_stops_at_the_cap(owner: AsyncEngine) -> None:
    for _ in range(5):
        await _attachment(owner, USER_A, expired=True)

    capped = await purge_expired_staged(owner, batch_size=2, max_batches=2, only_users=TEST_USERS)
    assert capped.purged == 4 and capped.more_left

    rest = await purge_expired_staged(owner, batch_size=2, max_batches=2, only_users=TEST_USERS)
    assert rest.purged == 1 and not rest.more_left


async def test_a_row_being_attached_is_skipped_not_waited_for(owner: AsyncEngine) -> None:
    """A note save holds the row lock: the purge skips it instead of blocking the cron run."""
    locked = await _attachment(owner, USER_A, expired=True)
    other = await _attachment(owner, USER_A, expired=True)
    async with owner.connect() as holder:
        await holder.execute(
            text("select 1 from app.note_attachments where object_path = :p for update"),
            {"p": locked},
        )
        result = await asyncio.wait_for(
            purge_expired_staged(owner, only_users=TEST_USERS), timeout=10
        )
        await holder.rollback()
    assert result.purged == 1
    assert await _paths(owner, "select object_path from app.note_attachments") == {locked}
    assert other not in await _paths(owner, "select object_path from app.note_attachments")


async def test_the_production_purge_query_runs_unfiltered(owner: AsyncEngine) -> None:
    """Production calls the purge without `only_users` (review round 7). Run that exact
    query in a transaction that is rolled back, so other accounts' rows are never touched."""
    expired = await _attachment(owner, USER_A, expired=True)
    async with owner.connect() as conn:
        tx = await conn.begin()
        deleted = (await conn.execute(staged._PURGE, {"batch": 10_000})).rowcount
        await tx.rollback()
    assert deleted >= 1
    assert expired in await _paths(owner, "select object_path from app.note_attachments")
