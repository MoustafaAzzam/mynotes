"""T061 — two parallel saves with the same version: exactly one wins (FR-NOTE-10; research R7).

The versioned `update ... where id and user_id and version = :expected returning` is atomic, so
the loser sees zero rows and gets 409, never a silent overwrite.
"""

from __future__ import annotations

import asyncio

import httpx
import pytest

from tests.integration.conftest import USER_A, AuthHeaders, paragraph_doc, save_body

pytestmark = [pytest.mark.integration, pytest.mark.usefixtures("clean_notes")]

NOTES = "/api/v1/notes"


@pytest.mark.parametrize("round_", range(5))
async def test_parallel_saves_with_the_same_version(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, round_: int
) -> None:
    headers = auth_headers(USER_A)
    created = await api.post(
        NOTES, json={"title": "Race", "content": paragraph_doc("start")}, headers=headers
    )
    assert created.status_code == 201
    url = f"{NOTES}/{created.json()['id']}"
    save = headers | {"If-Match": '"1"'}

    results = await asyncio.gather(
        api.patch(url, json=save_body("Left", "left"), headers=save),
        api.patch(url, json=save_body("Right", "right"), headers=save),
    )
    statuses = sorted(r.status_code for r in results)
    assert statuses == [200, 409], [r.text for r in results]

    winner = next(r for r in results if r.status_code == 200).json()
    loser = next(r for r in results if r.status_code == 409).json()["error"]
    assert loser["details"]["current_version"] == 2

    stored = (await api.get(url, headers=headers)).json()
    assert stored["version"] == 2
    assert stored["title"] == winner["title"]
