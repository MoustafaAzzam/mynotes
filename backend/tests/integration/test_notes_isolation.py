"""T060 — notes isolation between users (FR-AUTH-08, FR-NOTE-13; Art. III.2).

User B must get exactly the same 404 for A's note as for a note that does not exist: no
content, no hint that it exists. B's list never contains A's notes.
"""

from __future__ import annotations

import uuid

import httpx
import pytest

from tests.integration.conftest import USER_A, USER_B, AuthHeaders, paragraph_doc, save_body

pytestmark = [pytest.mark.integration, pytest.mark.usefixtures("clean_notes")]

NOTES = "/api/v1/notes"


@pytest.fixture
async def note_of_a(api: httpx.AsyncClient, auth_headers: AuthHeaders) -> dict[str, object]:
    res = await api.post(
        NOTES,
        json={"title": "A's secret", "content": paragraph_doc("secret body")},
        headers=auth_headers(USER_A),
    )
    assert res.status_code == 201
    note: dict[str, object] = res.json()
    return note


def _same_as_missing(res: httpx.Response, missing: httpx.Response) -> None:
    assert res.status_code == missing.status_code == 404
    body, other = res.json()["error"], missing.json()["error"]
    assert (body["code"], body["message"], body["details"]) == (
        other["code"],
        other["message"],
        other["details"],
    )
    assert "secret" not in res.text
    assert "etag" not in res.headers


async def test_b_cannot_get_a_note(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, note_of_a: dict[str, object]
) -> None:
    headers = auth_headers(USER_B)
    res = await api.get(f"{NOTES}/{note_of_a['id']}", headers=headers)
    missing = await api.get(f"{NOTES}/{uuid.uuid4()}", headers=headers)
    _same_as_missing(res, missing)


async def test_b_cannot_save_a_note(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, note_of_a: dict[str, object]
) -> None:
    headers = auth_headers(USER_B) | {"If-Match": '"1"'}
    res = await api.patch(f"{NOTES}/{note_of_a['id']}", json=save_body("hacked"), headers=headers)
    missing = await api.patch(f"{NOTES}/{uuid.uuid4()}", json=save_body("x"), headers=headers)
    _same_as_missing(res, missing)

    # A's note is unchanged.
    own = await api.get(f"{NOTES}/{note_of_a['id']}", headers=auth_headers(USER_A))
    assert own.json()["title"] == "A's secret"
    assert own.json()["version"] == 1


async def test_b_cannot_save_a_note_even_with_a_stale_version(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, note_of_a: dict[str, object]
) -> None:
    # A wrong version must not turn into a 409 that would reveal the note exists.
    headers = auth_headers(USER_B) | {"If-Match": '"99"'}
    res = await api.patch(f"{NOTES}/{note_of_a['id']}", json=save_body("x"), headers=headers)
    assert res.status_code == 404


async def test_b_cannot_delete_a_note(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, note_of_a: dict[str, object]
) -> None:
    res = await api.delete(f"{NOTES}/{note_of_a['id']}", headers=auth_headers(USER_B))
    assert res.status_code == 404
    still = await api.get(f"{NOTES}/{note_of_a['id']}", headers=auth_headers(USER_A))
    assert still.status_code == 200


async def test_b_list_never_contains_a_notes(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, note_of_a: dict[str, object]
) -> None:
    headers = auth_headers(USER_B)
    res = await api.post(
        NOTES, json={"title": "B's note", "content": paragraph_doc("b")}, headers=headers
    )
    assert res.status_code == 201
    items = (await api.get(NOTES, headers=headers)).json()["items"]
    assert [n["title"] for n in items] == ["B's note"]
    assert note_of_a["id"] not in {n["id"] for n in items}
