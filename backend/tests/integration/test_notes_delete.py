"""T097 — permanent note deletion over HTTP (FR-NOTE-07/08; contract `deleteNote`).

Hard delete inside `user_tx`: 204, then the note is gone for good. Its tag links go with it,
the tags themselves stay, and another user's note is a 404 that reveals nothing.
"""

from __future__ import annotations

import uuid
from typing import Any

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.db import user_transaction
from tests.integration.conftest import USER_A, USER_B, AuthHeaders, claims_for, save_body

pytestmark = [pytest.mark.integration, pytest.mark.usefixtures("clean_notes")]

NOTES = "/api/v1/notes"
TAGS = "/api/v1/tags"


async def _note_with_tags(
    api: httpx.AsyncClient, headers: dict[str, str], *names: str
) -> tuple[str, list[str]]:
    tag_ids = []
    for name in names:
        res = await api.post(TAGS, json={"name": name}, headers=headers)
        assert res.status_code == 201, res.text
        tag_ids.append(res.json()["id"])
    res = await api.post(NOTES, json=save_body("Doomed", "bye", tag_ids=tag_ids), headers=headers)
    assert res.status_code == 201, res.text
    return res.json()["id"], tag_ids


async def test_delete_removes_the_note_and_its_tag_links_but_keeps_tags(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, engine: AsyncEngine
) -> None:
    a = auth_headers(USER_A)
    note_id, tag_ids = await _note_with_tags(api, a, "work", "home")
    keep = await api.post(NOTES, json=save_body("Keeper", tag_ids=[tag_ids[0]]), headers=a)
    assert keep.status_code == 201

    res = await api.delete(f"{NOTES}/{note_id}", headers=a)
    assert res.status_code == 204, res.text
    assert res.content == b""

    assert (await api.get(f"{NOTES}/{note_id}", headers=a)).status_code == 404
    listed = (await api.get(NOTES, headers=a)).json()["items"]
    assert [n["title"] for n in listed] == ["Keeper"]

    async with user_transaction(engine, claims_for(USER_A)) as conn:
        links = await conn.execute(
            text("select count(*) from app.note_tags where note_id = :id"), {"id": note_id}
        )
        assert links.scalar_one() == 0
    tags = {t["id"]: t for t in (await api.get(TAGS, headers=a)).json()["items"]}
    assert set(tags) == set(tag_ids)  # the tags remain
    assert tags[tag_ids[0]]["note_count"] == 1  # only the kept note
    assert tags[tag_ids[1]]["note_count"] == 0


def _without_request_id(body: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in body["error"].items() if k != "request_id"}


async def test_second_delete_is_404(api: httpx.AsyncClient, auth_headers: AuthHeaders) -> None:
    a = auth_headers(USER_A)
    note_id, _ = await _note_with_tags(api, a)
    assert (await api.delete(f"{NOTES}/{note_id}", headers=a)).status_code == 204
    again = await api.delete(f"{NOTES}/{note_id}", headers=a)
    assert again.status_code == 404
    assert again.json()["error"]["code"] == "NOT_FOUND"


async def test_another_users_note_is_404_and_untouched(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    a, b = auth_headers(USER_A), auth_headers(USER_B)
    note_id, _ = await _note_with_tags(api, a, "private")

    res = await api.delete(f"{NOTES}/{note_id}", headers=b)
    assert res.status_code == 404
    missing = await api.delete(f"{NOTES}/{uuid.uuid4()}", headers=b)
    assert missing.status_code == 404
    # The same answer as a note that never existed (only the request id differs).
    assert _without_request_id(res.json()) == _without_request_id(missing.json())
    assert (await api.get(f"{NOTES}/{note_id}", headers=a)).status_code == 200


async def test_delete_requires_sign_in_and_a_valid_id(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    assert (await api.delete(f"{NOTES}/{uuid.uuid4()}")).status_code == 401
    res = await api.delete(f"{NOTES}/not-a-uuid", headers=auth_headers(USER_A))
    assert res.status_code == 422
