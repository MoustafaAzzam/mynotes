"""T062 — save latency (SC-004: Save → "Saved" within 2 s).

200 sequential `PATCH /notes/{note_id}` saves of a ~20 KB note for one user, through the full
app (auth, validation, RLS transaction) against the local stack. The p95 server time must stay
under 1.5 s, which leaves margin for the browser round trip. Results go in docs/reports/T062.md.
"""

from __future__ import annotations

import json
import statistics
import time
from collections.abc import Iterator

import httpx
import pytest

from app.core.security import limiter
from tests.integration.conftest import USER_A, AuthHeaders, paragraph_doc, save_body

pytestmark = [pytest.mark.integration, pytest.mark.usefixtures("clean_notes")]

NOTES = "/api/v1/notes"
SAVES = 200
P95_BUDGET_S = 1.5


@pytest.fixture
def no_rate_limit() -> Iterator[None]:
    # 200 saves in a row exceed the 120/minute write limit by design; this test measures latency.
    limiter.enabled = False
    yield
    limiter.enabled = True


def twenty_kb_doc(i: int) -> dict[str, object]:
    # 40 paragraphs of ~500 characters, mixed Arabic and English, about 20 KB of JSON.
    words = ("note مرحبا text نص save حفظ ") * 12
    return paragraph_doc(*[f"{i}-{p} {words}" for p in range(40)])


@pytest.mark.usefixtures("no_rate_limit")
async def test_p95_save_time_under_budget(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    headers = auth_headers(USER_A)
    doc = twenty_kb_doc(0)
    size = len(json.dumps(doc, ensure_ascii=False).encode())
    assert 18_000 <= size <= 30_000, size

    created = await api.post(NOTES, json={"title": "Perf", "content": doc}, headers=headers)
    assert created.status_code == 201
    url = f"{NOTES}/{created.json()['id']}"

    timings: list[float] = []
    for version in range(1, SAVES + 1):
        body = save_body(f"Perf {version}", content=twenty_kb_doc(version))
        start = time.perf_counter()
        res = await api.patch(url, json=body, headers=headers | {"If-Match": f'"{version}"'})
        timings.append(time.perf_counter() - start)
        assert res.status_code == 200, res.text

    timings.sort()
    p50 = statistics.median(timings)
    p95 = timings[int(len(timings) * 0.95) - 1]
    print(
        f"\nT062 saves={SAVES} doc_bytes={size} p50={p50 * 1000:.1f}ms "
        f"p95={p95 * 1000:.1f}ms max={timings[-1] * 1000:.1f}ms"
    )
    assert p95 < P95_BUDGET_S
