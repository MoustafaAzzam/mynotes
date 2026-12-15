"""T084 — list, search, filter and sort for a user with 1,000 notes (SC-005: results within 1 s).

1,000 notes (mixed Arabic/English, ~1.5 KB of text each, spread over a year, 10% pinned, 25
tags) are seeded directly as the database owner, because the API can't set past timestamps.
Every query then goes through the full app (auth, validation, RLS transaction). The p95 server
time of each query must stay under 1 s. Run with `-s` to print the `EXPLAIN ANALYZE` plans
recorded in docs/reports/T084.md.
"""

from __future__ import annotations

import statistics
import time
from collections.abc import AsyncIterator, Iterator
from typing import Any

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from app.core.config import Settings
from app.core.db import user_transaction
from app.core.security import limiter
from app.modules.notes import repo
from tests.integration.conftest import USER_A, AuthHeaders, claims_for

pytestmark = [pytest.mark.integration, pytest.mark.usefixtures("clean_notes")]

NOTES = "/api/v1/notes"
N_NOTES = 1_000
N_TAGS = 25
RUNS = 20
P95_BUDGET_S = 1.0
# The local stack's owner role (supabase start). Seeding only; never used by the app.
OWNER_URL = "postgresql+asyncpg://postgres:postgres@127.0.0.1:54322/postgres"

_SEED = [
    """
insert into app.tags (user_id, name)
select :user_id, 'tag ' || g from generate_series(1, :n_tags) g
""",
    """
insert into app.notes
  (user_id, title, content, content_text, is_pinned, color, created_at, updated_at, version)
select :user_id,
       case when g % 3 = 0 then 'ملاحظة رقم ' || g else 'Note number ' || g end,
       jsonb_build_object('type', 'doc', 'content', jsonb_build_array(jsonb_build_object(
         'type', 'paragraph', 'content', jsonb_build_array(jsonb_build_object(
           'type', 'text', 'text', body))))),
       body,
       g % 10 = 0,
       (array['red', 'blue', 'green', null])[1 + g % 4],
       now() - make_interval(days => g % 365, secs => g),
       now() - make_interval(hours => g),
       1
from generate_series(1, :n_notes) g,
     lateral (select repeat('meeting agenda اجتماع ملخص budget review مراجعة ', 30)
                     || ' unique' || g as body) b
""",
    """
insert into app.note_tags (note_id, tag_id, user_id)
select n.id, t.id, :user_id
from (select id, row_number() over (order by id) as k from app.notes where user_id = :user_id) n
join (select id, row_number() over (order by id) as k from app.tags where user_id = :user_id) t
  on t.k = 1 + (n.k % :n_tags)
""",
]


@pytest.fixture
def no_rate_limit() -> Iterator[None]:
    limiter.enabled = False
    yield
    limiter.enabled = True


@pytest.fixture
async def seeded(local_settings: Settings) -> AsyncIterator[str]:
    """Seeds the notes; yields the id of the first tag (for the filter queries)."""
    assert local_settings.supabase_url.host in {"127.0.0.1", "localhost"}
    owner = create_async_engine(OWNER_URL, pool_size=1)
    try:
        async with owner.begin() as conn:
            params = {"user_id": USER_A, "n_tags": N_TAGS, "n_notes": N_NOTES}
            for statement in _SEED:
                await conn.execute(text(statement), params)
            for table in ("app.notes", "app.note_tags", "app.tags"):
                await conn.execute(text(f"analyze {table}"))
            tag_id = (
                await conn.execute(
                    text("select id from app.tags where user_id = :u and name = 'tag 1'"),
                    {"u": USER_A},
                )
            ).scalar_one()
        yield str(tag_id)
    finally:
        await owner.dispose()


def queries(tag_id: str) -> dict[str, dict[str, Any]]:
    return {
        "default (modified, newest first)": {},
        "sort title asc": {"sort": "title", "order": "asc"},
        "sort created asc": {"sort": "created_at", "order": "asc"},
        "search latin": {"q": "unique77"},
        "search arabic": {"q": "ملاحظة رقم 9"},
        "search common word": {"q": "budget"},
        "filter tag": {"tag_id": tag_id},
        "search + tag + title desc": {"q": "number", "tag_id": tag_id, "sort": "title"},
    }


@pytest.mark.usefixtures("no_rate_limit")
async def test_p95_under_one_second_with_1000_notes(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, seeded: str, engine: AsyncEngine
) -> None:
    headers = auth_headers(USER_A)
    total = 0
    cursor = None
    while True:
        page = (
            await api.get(
                NOTES,
                params={"limit": 100} | ({"cursor": cursor} if cursor else {}),
                headers=headers,
            )
        ).json()
        total += len(page["items"])
        cursor = page["next_cursor"]
        if cursor is None:
            break
    assert total == N_NOTES

    results: dict[str, float] = {}
    for name, params in queries(seeded).items():
        timings = []
        for _ in range(RUNS):
            start = time.perf_counter()
            res = await api.get(NOTES, params=params, headers=headers)
            timings.append(time.perf_counter() - start)
            assert res.status_code == 200, res.text
        # Page 2 as well: the keyset continuation is the other query shape.
        nxt = res.json()["next_cursor"]
        if nxt:
            start = time.perf_counter()
            assert (
                await api.get(NOTES, params=params | {"cursor": nxt}, headers=headers)
            ).status_code == 200
            timings.append(time.perf_counter() - start)
        p95 = statistics.quantiles(timings, n=20)[18]
        results[name] = p95
        print(
            f"[T084] {name}: p95 {p95 * 1000:.1f} ms,"
            f" median {statistics.median(timings) * 1000:.1f} ms"
        )

    await print_plans(engine, seeded)
    slow = {k: v for k, v in results.items() if v >= P95_BUDGET_S}
    assert not slow, slow


async def print_plans(engine: AsyncEngine, tag_id: str) -> None:
    import uuid

    shapes = {
        "default": repo.ListQuery(),
        "title asc": repo.ListQuery(sort="title", order="asc"),
        "search arabic": repo.ListQuery(q="ملاحظة رقم 9"),
        "search common": repo.ListQuery(q="budget"),
        "tag filter": repo.ListQuery(tag_id=uuid.UUID(tag_id)),
    }
    async with user_transaction(engine, claims_for(USER_A)) as conn:
        for name, query in shapes.items():
            sql, params = repo.list_statement(query)
            params["user_id"] = USER_A
            rows = (
                await conn.execute(
                    text(f"explain (analyze, costs off, timing off, summary on) {sql}"), params
                )
            ).all()
            print(f"\n[T084 plan] {name}")
            for row in rows:
                # Plans quote the Arabic search text; keep it printable on any console.
                print("   ", str(row[0]).encode("ascii", "backslashreplace").decode())
