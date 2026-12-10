"""T081 — tags over HTTP: create, list with note counts, rename, delete (FR-TAG-01, FR-TAG-04;
contracts `listTags`, `createTag`, `renameTag`, `deleteTag`).
"""

from __future__ import annotations

import uuid

import httpx
import pytest

from tests.integration.conftest import USER_A, USER_B, AuthHeaders, save_body

pytestmark = [pytest.mark.integration, pytest.mark.usefixtures("clean_notes")]

TAGS = "/api/v1/tags"
NOTES = "/api/v1/notes"


async def make_tag(api: httpx.AsyncClient, headers: dict[str, str], name: str) -> dict[str, object]:
    res = await api.post(TAGS, json={"name": name}, headers=headers)
    assert res.status_code == 201, res.text
    tag: dict[str, object] = res.json()
    return tag


async def test_create_normalizes_and_lists_alphabetically_with_counts(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    a = auth_headers(USER_A)
    work = await make_tag(api, a, "  Work \t  Projects ")
    assert work["name"] == "Work Projects"
    assert work["note_count"] == 0
    uuid.UUID(str(work["id"]))
    home = await make_tag(api, a, "home")
    arabic = await make_tag(api, a, "عمل")

    res = await api.post(NOTES, json=save_body("n", tag_ids=[work["id"], arabic["id"]]), headers=a)
    assert res.status_code == 201, res.text

    listed = (await api.get(TAGS, headers=a)).json()["items"]
    assert [t["name"] for t in listed] == ["home", "Work Projects", "عمل"]
    counts = {t["id"]: t["note_count"] for t in listed}
    assert counts == {home["id"]: 0, work["id"]: 1, arabic["id"]: 1}


@pytest.mark.parametrize("variant", ["work", "WORK", "  Work  ", "Work"])
async def test_duplicate_names_conflict_case_insensitively(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, variant: str
) -> None:
    a = auth_headers(USER_A)
    await make_tag(api, a, "Work")
    res = await api.post(TAGS, json={"name": variant}, headers=a)
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "DUPLICATE_TAG"


async def test_names_are_per_user(api: httpx.AsyncClient, auth_headers: AuthHeaders) -> None:
    await make_tag(api, auth_headers(USER_A), "Shared name")
    await make_tag(api, auth_headers(USER_B), "shared NAME")
    assert len((await api.get(TAGS, headers=auth_headers(USER_A))).json()["items"]) == 1


@pytest.mark.parametrize("name", ["", "   ", "\u200b", "t" * 51, "a" + " " * 10 + "b" * 49])
async def test_invalid_names_are_422(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, name: str
) -> None:
    res = await api.post(TAGS, json={"name": name}, headers=auth_headers(USER_A))
    assert res.status_code == 422
    assert res.json()["error"]["code"] == "VALIDATION_ERROR"


async def test_inner_spaces_collapse_before_the_length_check(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    name = "a" + " " * 30 + "b" * 48  # 79 raw characters, 50 after collapsing
    res = await api.post(TAGS, json={"name": name}, headers=auth_headers(USER_A))
    assert res.status_code == 201, res.text
    assert res.json()["name"] == "a " + "b" * 48


async def test_extra_fields_are_rejected(api: httpx.AsyncClient, auth_headers: AuthHeaders) -> None:
    res = await api.post(
        TAGS, json={"name": "x", "user_id": str(USER_B)}, headers=auth_headers(USER_A)
    )
    assert res.status_code == 422


async def test_rename(api: httpx.AsyncClient, auth_headers: AuthHeaders) -> None:
    a = auth_headers(USER_A)
    tag = await make_tag(api, a, "Old")
    res = await api.patch(f"{TAGS}/{tag['id']}", json={"name": "New name"}, headers=a)
    assert res.status_code == 200, res.text
    assert res.json()["name"] == "New name"
    assert res.json()["id"] == tag["id"]

    # Changing only the case of its own name is allowed.
    res = await api.patch(f"{TAGS}/{tag['id']}", json={"name": "NEW NAME"}, headers=a)
    assert res.status_code == 200, res.text


async def test_rename_to_a_taken_name_is_409(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    a = auth_headers(USER_A)
    await make_tag(api, a, "Taken")
    tag = await make_tag(api, a, "Other")
    res = await api.patch(f"{TAGS}/{tag['id']}", json={"name": "taken"}, headers=a)
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "DUPLICATE_TAG"
    # The failed rename changed nothing.
    names = [t["name"] for t in (await api.get(TAGS, headers=a)).json()["items"]]
    assert names == ["Other", "Taken"]


async def test_delete_removes_assignments_and_keeps_notes(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    a = auth_headers(USER_A)
    tag = await make_tag(api, a, "Temp")
    note = (await api.post(NOTES, json=save_body("kept", tag_ids=[tag["id"]]), headers=a)).json()
    assert [t["name"] for t in note["tags"]] == ["Temp"]

    res = await api.delete(f"{TAGS}/{tag['id']}", headers=a)
    assert res.status_code == 204
    assert res.content == b""

    reloaded = await api.get(f"{NOTES}/{note['id']}", headers=a)
    assert reloaded.status_code == 200
    assert reloaded.json()["tags"] == []
    assert reloaded.json()["version"] == note["version"]  # the note itself is untouched
    assert (await api.get(TAGS, headers=a)).json()["items"] == []


@pytest.mark.parametrize("method", ["patch", "delete"])
async def test_another_users_tag_is_404(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, method: str
) -> None:
    tag = await make_tag(api, auth_headers(USER_A), "Private")
    kwargs: dict[str, object] = {"headers": auth_headers(USER_B)}
    if method == "patch":
        kwargs["json"] = {"name": "Private"}  # even a "taken" name reveals nothing
    res = await getattr(api, method)(f"{TAGS}/{tag['id']}", **kwargs)
    assert res.status_code == 404
    assert res.json()["error"]["code"] == "NOT_FOUND"
    names = [t["name"] for t in (await api.get(TAGS, headers=auth_headers(USER_A))).json()["items"]]
    assert names == ["Private"]


async def test_unknown_tag_is_404(api: httpx.AsyncClient, auth_headers: AuthHeaders) -> None:
    res = await api.delete(f"{TAGS}/{uuid.uuid4()}", headers=auth_headers(USER_A))
    assert res.status_code == 404


async def test_tags_need_a_session(api: httpx.AsyncClient) -> None:
    assert (await api.get(TAGS)).status_code == 401
    assert (await api.post(TAGS, json={"name": "x"})).status_code == 401


async def test_concurrent_creates_never_pass_the_cap(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The count check and insert are serialized per user (US3 review): parallel creates at the
    cap can't both succeed."""
    import asyncio

    from app.modules.tags import service

    monkeypatch.setattr(service, "TAGS_PER_USER_MAX", 3)
    a = auth_headers(USER_A)
    results = await asyncio.gather(
        *(api.post(TAGS, json={"name": f"t{i}"}, headers=a) for i in range(8))
    )
    assert sorted(r.status_code for r in results) == [201] * 3 + [422] * 5
    assert len((await api.get(TAGS, headers=a)).json()["items"]) == 3
