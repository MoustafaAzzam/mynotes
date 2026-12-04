"""T059 — notes create / get / save over HTTP (FR-NOTE-01..06, -09, -10, -12; research R7;
contracts `createNote`, `getNote`, `saveNote`).
"""

from __future__ import annotations

import uuid
from typing import Any

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.db import user_transaction
from app.core.richtext import derive_text
from tests.integration.conftest import USER_A, AuthHeaders, claims_for, paragraph_doc, save_body

pytestmark = [pytest.mark.integration, pytest.mark.usefixtures("clean_notes")]

NOTES = "/api/v1/notes"


async def create(api: httpx.AsyncClient, headers: dict[str, str], **body: Any) -> httpx.Response:
    payload = {"title": "First note", "content": paragraph_doc("Hello مرحبا")} | body
    return await api.post(NOTES, json=payload, headers=headers)


async def test_create_returns_201_with_etag_location_and_the_note(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    res = await create(api, auth_headers(USER_A), is_pinned=True, color="teal")
    assert res.status_code == 201, res.text
    note = res.json()
    assert res.headers["etag"] == '"1"'
    assert res.headers["location"] == f"{NOTES}/{note['id']}"
    assert note["version"] == 1
    assert note["title"] == "First note"
    assert note["content"] == paragraph_doc("Hello مرحبا")
    assert note["snippet"] == "Hello مرحبا"
    assert note["is_pinned"] is True
    assert note["color"] == "teal"
    assert note["tags"] == []
    assert note["attachments"] == []
    assert note["attachment_count"] == 0
    assert note["created_at"] == note["updated_at"]
    uuid.UUID(note["id"])


async def test_create_defaults_and_title_normalization(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    # "\u00e9" as e + combining accent is stored NFC-normalized; surrounding spaces are trimmed.
    res = await create(api, auth_headers(USER_A), title="  Cafe\u0301  ")
    assert res.status_code == 201, res.text
    note = res.json()
    assert note["title"] == "Caf\u00e9"
    assert note["is_pinned"] is False
    assert note["color"] is None


async def test_get_returns_the_note_with_etag(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    headers = auth_headers(USER_A)
    created = (await create(api, headers)).json()
    res = await api.get(f"{NOTES}/{created['id']}", headers=headers)
    assert res.status_code == 200
    assert res.headers["etag"] == '"1"'
    assert res.json() == created


async def test_get_unknown_note_is_404(api: httpx.AsyncClient, auth_headers: AuthHeaders) -> None:
    res = await api.get(f"{NOTES}/{uuid.uuid4()}", headers=auth_headers(USER_A))
    assert res.status_code == 404
    assert res.json()["error"]["code"] == "NOT_FOUND"


async def test_get_with_malformed_id_is_422(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    res = await api.get(f"{NOTES}/not-a-uuid", headers=auth_headers(USER_A))
    assert res.status_code == 422


async def test_save_with_if_match_bumps_version_and_updated_at(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, engine: AsyncEngine
) -> None:
    headers = auth_headers(USER_A)
    created = (await create(api, headers)).json()
    body = save_body("Renamed", "New body", "Second paragraph", is_pinned=True, color="red")
    res = await api.patch(
        f"{NOTES}/{created['id']}", json=body, headers=headers | {"If-Match": '"1"'}
    )
    assert res.status_code == 200, res.text
    saved = res.json()
    assert res.headers["etag"] == '"2"'
    assert saved["version"] == 2
    assert saved["title"] == "Renamed"
    assert saved["content"] == body["content"]
    assert saved["is_pinned"] is True
    assert saved["color"] == "red"
    assert saved["created_at"] == created["created_at"]
    assert saved["updated_at"] > created["updated_at"]

    # The server derived content_text from the saved content (data-model "app.notes").
    async with user_transaction(engine, claims_for(USER_A)) as conn:
        stored = (
            await conn.execute(
                text("select content, content_text from app.notes where id = :id"),
                {"id": created["id"]},
            )
        ).one()
    assert stored.content_text == derive_text(stored.content) == "New body\nSecond paragraph"

    # Reload gives the identical saved note.
    again = await api.get(f"{NOTES}/{created['id']}", headers=headers)
    assert again.json() == saved


async def test_save_accepts_an_unquoted_version(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    headers = auth_headers(USER_A)
    created = (await create(api, headers)).json()
    res = await api.patch(
        f"{NOTES}/{created['id']}", json=save_body(), headers=headers | {"If-Match": "1"}
    )
    assert res.status_code == 200, res.text


@pytest.mark.parametrize("if_match", [None, "", "*", '"abc"', 'W/"x"'])
async def test_save_without_a_usable_if_match_is_428(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, if_match: str | None
) -> None:
    headers = auth_headers(USER_A)
    created = (await create(api, headers)).json()
    extra = {} if if_match is None else {"If-Match": if_match}
    res = await api.patch(f"{NOTES}/{created['id']}", json=save_body(), headers=headers | extra)
    assert res.status_code == 428
    assert res.json()["error"]["code"] == "PRECONDITION_REQUIRED"
    # Nothing was saved.
    assert (await api.get(f"{NOTES}/{created['id']}", headers=headers)).json()["version"] == 1


async def test_stale_version_is_409_with_the_current_version(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    headers = auth_headers(USER_A)
    created = (await create(api, headers)).json()
    url = f"{NOTES}/{created['id']}"
    first = await api.patch(url, json=save_body("Tab 1"), headers=headers | {"If-Match": '"1"'})
    assert first.status_code == 200
    stale = await api.patch(url, json=save_body("Tab 2"), headers=headers | {"If-Match": '"1"'})
    assert stale.status_code == 409
    error = stale.json()["error"]
    assert error["code"] == "NOTE_VERSION_CONFLICT"
    assert error["details"]["current_version"] == 2
    assert error["details"]["current_updated_at"]
    # The first save is intact.
    assert (await api.get(url, headers=headers)).json()["title"] == "Tab 1"


async def test_saving_a_note_deleted_elsewhere_is_404(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, engine: AsyncEngine
) -> None:
    headers = auth_headers(USER_A)
    created = (await create(api, headers)).json()
    async with user_transaction(engine, claims_for(USER_A)) as conn:
        await conn.execute(text("delete from app.notes where id = :id"), {"id": created["id"]})
    res = await api.patch(
        f"{NOTES}/{created['id']}", json=save_body(), headers=headers | {"If-Match": '"1"'}
    )
    assert res.status_code == 404
    assert res.json()["error"]["code"] == "NOT_FOUND"


def _fields(res: httpx.Response) -> set[str]:
    assert res.status_code == 422, res.text
    error = res.json()["error"]
    assert error["code"] == "VALIDATION_ERROR"
    return {f["field"] for f in error["details"]["fields"]}


@pytest.mark.parametrize("title", ["", "   ", "\u00a0\t", "x" * 201])
async def test_invalid_title_is_422_on_create_and_save(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, title: str
) -> None:
    headers = auth_headers(USER_A)
    assert "title" in _fields(await create(api, headers, title=title))
    created = (await create(api, headers)).json()
    res = await api.patch(
        f"{NOTES}/{created['id']}", json=save_body(title), headers=headers | {"If-Match": '"1"'}
    )
    assert "title" in _fields(res)


@pytest.mark.parametrize(
    "content",
    [
        paragraph_doc(""),
        paragraph_doc("", "", ""),
        paragraph_doc("   "),
        {"type": "doc", "content": []},
    ],
)
async def test_blank_content_is_422_on_create_and_save(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, content: dict[str, Any]
) -> None:
    headers = auth_headers(USER_A)
    assert "content" in _fields(await create(api, headers, content=content))
    created = (await create(api, headers)).json()
    res = await api.patch(
        f"{NOTES}/{created['id']}",
        json=save_body(content=content),
        headers=headers | {"If-Match": '"1"'},
    )
    assert "content" in _fields(res)


async def test_blank_title_and_content_report_both_fields(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    fields = _fields(await create(api, auth_headers(USER_A), title=" ", content=paragraph_doc("")))
    assert {"title", "content"} <= fields


async def test_disallowed_content_is_422(api: httpx.AsyncClient, auth_headers: AuthHeaders) -> None:
    bad = {
        "type": "doc",
        "content": [
            {
                "type": "paragraph",
                "content": [
                    {
                        "type": "text",
                        "text": "click",
                        "marks": [{"type": "link", "attrs": {"href": "javascript:alert(1)"}}],
                    }
                ],
            }
        ],
    }
    assert "content" in _fields(await create(api, auth_headers(USER_A), content=bad))


async def test_oversized_content_is_413(api: httpx.AsyncClient, auth_headers: AuthHeaders) -> None:
    big = paragraph_doc(*["x" * 1000 for _ in range(1100)])
    res = await create(api, auth_headers(USER_A), content=big)
    assert res.status_code == 413
    assert res.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"


@pytest.mark.parametrize(
    "extra",
    [
        {"color": "black"},
        {"user_id": str(USER_A)},
        {"version": 7},
        {"tag_ids": ["not-a-uuid"]},
    ],
)
async def test_invalid_or_unknown_fields_are_422(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, extra: dict[str, Any]
) -> None:
    res = await create(api, auth_headers(USER_A), **extra)
    assert res.status_code == 422, res.text


async def test_save_requires_the_whole_draft(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    headers = auth_headers(USER_A)
    created = (await create(api, headers)).json()
    partial = {"title": "Only a title"}
    res = await api.patch(
        f"{NOTES}/{created['id']}", json=partial, headers=headers | {"If-Match": '"1"'}
    )
    assert res.status_code == 422


async def test_unknown_tag_or_attachment_ids_are_404_without_saving(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    headers = auth_headers(USER_A)
    created = (await create(api, headers)).json()
    url = f"{NOTES}/{created['id']}"
    for field in ("tag_ids", "attachment_ids"):
        body = save_body("Changed", **{field: [str(uuid.uuid4())]})
        res = await api.patch(url, json=body, headers=headers | {"If-Match": '"1"'})
        assert res.status_code == 404, (field, res.text)
    assert (await api.get(url, headers=headers)).json()["version"] == 1


async def test_content_referencing_an_unlisted_attachment_is_422(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    content = {
        "type": "doc",
        "content": [
            {"type": "paragraph", "content": [{"type": "text", "text": "see image"}]},
            {"type": "image", "attrs": {"attachmentId": str(uuid.uuid4()), "alt": ""}},
        ],
    }
    assert "content" in _fields(await create(api, auth_headers(USER_A), content=content))


async def test_list_returns_own_notes_newest_first(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    headers = auth_headers(USER_A)
    first = (await create(api, headers, title="Older")).json()
    second = (await create(api, headers, title="Newer")).json()
    res = await api.get(NOTES, headers=headers)
    assert res.status_code == 200
    page = res.json()
    assert [n["id"] for n in page["items"]] == [second["id"], first["id"]]
    assert page["next_cursor"] is None
    summary = page["items"][0]
    assert "content" not in summary
    assert summary["snippet"] == "Hello مرحبا"
    assert set(summary) == {
        "id",
        "title",
        "snippet",
        "is_pinned",
        "color",
        "tags",
        "attachment_count",
        "version",
        "created_at",
        "updated_at",
    }


async def test_list_puts_pinned_notes_first(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    headers = auth_headers(USER_A)
    pinned = (await create(api, headers, title="Pinned", is_pinned=True)).json()
    await create(api, headers, title="Later")
    items = (await api.get(NOTES, headers=headers)).json()["items"]
    assert items[0]["id"] == pinned["id"]


async def test_snippet_is_at_most_200_characters(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    note = (await create(api, auth_headers(USER_A), content=paragraph_doc("ab" * 300))).json()
    assert note["snippet"] == ("ab" * 300)[:200]
