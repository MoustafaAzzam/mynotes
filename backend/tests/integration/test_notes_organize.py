"""T082 — pin, color and tags persist only through Save; pinned-first ordering for every sort
and order; keyset pages; `limit` bounds; tag filter (FR-NOTE-09/10, FR-TAG-02/03, FR-SORT-*,
FR-PIN-01, FR-LIST-01; research R7, R12).
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

import httpx
import pytest

from tests.integration.conftest import USER_A, USER_B, AuthHeaders, save_body

pytestmark = [pytest.mark.integration, pytest.mark.usefixtures("clean_notes")]

NOTES = "/api/v1/notes"
TAGS = "/api/v1/tags"


async def tag(api: httpx.AsyncClient, headers: dict[str, str], name: str) -> str:
    res = await api.post(TAGS, json={"name": name}, headers=headers)
    assert res.status_code == 201, res.text
    return str(res.json()["id"])


async def note(
    api: httpx.AsyncClient, headers: dict[str, str], title: str, **body: Any
) -> dict[str, Any]:
    payload = save_body(title, f"body of {title}")
    payload.update(body)
    res = await api.post(NOTES, json=payload, headers=headers)
    assert res.status_code == 201, res.text
    created: dict[str, Any] = res.json()
    return created


async def save(
    api: httpx.AsyncClient, headers: dict[str, str], current: dict[str, Any], **changes: Any
) -> httpx.Response:
    body = save_body(current["title"], f"body of {current['title']}")
    body.update(
        is_pinned=current["is_pinned"],
        color=current["color"],
        tag_ids=[t["id"] for t in current["tags"]],
    )
    body.update(changes)
    return await api.patch(
        f"{NOTES}/{current['id']}",
        json=body,
        headers=headers | {"If-Match": f'"{current["version"]}"'},
    )


async def listing(api: httpx.AsyncClient, headers: dict[str, str], **params: Any) -> dict[str, Any]:
    res = await api.get(NOTES, params=params, headers=headers)
    assert res.status_code == 200, res.text
    page: dict[str, Any] = res.json()
    return page


async def all_pages(
    api: httpx.AsyncClient, headers: dict[str, str], **params: Any
) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    cursor: str | None = None
    for _ in range(50):
        query = dict(params) | ({"cursor": cursor} if cursor else {})
        page = await listing(api, headers, **query)
        items.extend(page["items"])
        cursor = page["next_cursor"]
        if cursor is None:
            return items
    raise AssertionError("pagination did not end")


# ---------- Save persists pin, color and tags -----------------------------------------------


async def test_save_persists_pin_color_and_replaces_tags(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    a = auth_headers(USER_A)
    work, home, travel = [await tag(api, a, n) for n in ("work", "home", "travel")]
    created = await note(api, a, "Plan", tag_ids=[work, home])
    assert {t["name"] for t in created["tags"]} == {"work", "home"}
    assert [t["name"] for t in created["tags"]] == ["home", "work"]  # alphabetical

    res = await save(api, a, created, is_pinned=True, color="green", tag_ids=[home, travel])
    assert res.status_code == 200, res.text
    saved = res.json()
    assert saved["version"] == created["version"] + 1
    assert saved["is_pinned"] is True
    assert saved["color"] == "green"
    assert [t["name"] for t in saved["tags"]] == ["home", "travel"]
    assert res.headers["etag"] == f'"{saved["version"]}"'

    reloaded = (await api.get(f"{NOTES}/{created['id']}", headers=a)).json()
    assert reloaded["tags"] == saved["tags"]
    assert reloaded["is_pinned"] is True

    # Clearing everything is a save too.
    res = await save(api, a, saved, is_pinned=False, color=None, tag_ids=[])
    assert res.status_code == 200, res.text
    assert res.json()["tags"] == []
    assert res.json()["version"] == saved["version"] + 1


async def test_a_pin_only_change_still_bumps_the_version(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    a = auth_headers(USER_A)
    created = await note(api, a, "Pin me")
    res = await save(api, a, created, is_pinned=True)
    assert res.status_code == 200
    assert res.json()["version"] == 2
    stale = await save(api, a, created, is_pinned=False)  # still at version 1
    assert stale.status_code == 409


@pytest.mark.parametrize("where", ["create", "save"])
async def test_foreign_or_unknown_tag_ids_are_404_and_change_nothing(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, where: str
) -> None:
    a, b = auth_headers(USER_A), auth_headers(USER_B)
    mine = await tag(api, a, "mine")
    theirs = await tag(api, b, "theirs")
    for bad in ([theirs], [mine, theirs], [str(uuid.uuid4())]):
        if where == "create":
            res = await api.post(NOTES, json=save_body("x", tag_ids=bad), headers=a)
        else:
            created = await note(api, a, "keep", tag_ids=[mine])
            res = await save(api, a, created, tag_ids=bad, title="changed")
            reloaded = (await api.get(f"{NOTES}/{created['id']}", headers=a)).json()
            assert reloaded["title"] == "keep"
            assert reloaded["version"] == created["version"]
            assert [t["id"] for t in reloaded["tags"]] == [mine]
        assert res.status_code == 404, res.text
        assert res.json()["error"]["code"] == "NOT_FOUND"
        # The editor tells a missing tag apart from a missing note (US3 review).
        assert res.json()["error"]["details"] == {"field": "tag_ids"}
    # B's tag has no assignment to A's notes.
    assert (await api.get(TAGS, headers=b)).json()["items"][0]["note_count"] == 0


async def test_duplicate_tag_ids_are_422(api: httpx.AsyncClient, auth_headers: AuthHeaders) -> None:
    a = auth_headers(USER_A)
    t = await tag(api, a, "dup")
    res = await api.post(NOTES, json=save_body("x", tag_ids=[t, t]), headers=a)
    assert res.status_code == 422


# ---------- ordering and pages ----------------------------------------------------------------

TITLES = ["delta", "Alpha", "charlie", "echo", "bravo", "echo", "golf", "Foxtrot"]
PINNED = {"charlie", "golf", "echo"}  # one "echo" of the two is pinned (below)


async def seed(api: httpx.AsyncClient, a: dict[str, str]) -> list[dict[str, Any]]:
    notes = []
    pinned_echo = False
    for title in TITLES:
        pin = title in PINNED and not (title == "echo" and pinned_echo)
        pinned_echo = pinned_echo or (title == "echo" and pin)
        notes.append(await note(api, a, title, is_pinned=pin))
    return notes


def expected_order(notes: list[dict[str, Any]], sort: str, order: str) -> list[str]:
    def value(n: dict[str, Any]) -> Any:
        return n["title"].lower() if sort == "title" else datetime.fromisoformat(n[sort])

    reverse = order == "desc"
    ordered: list[dict[str, Any]] = []
    for pinned in (True, False):
        group = [n for n in notes if n["is_pinned"] is pinned]
        group.sort(key=lambda n: (value(n), uuid.UUID(n["id"])), reverse=reverse)
        ordered.extend(group)
    return [n["id"] for n in ordered]


@pytest.mark.parametrize("sort", ["updated_at", "created_at", "title"])
@pytest.mark.parametrize("order", ["asc", "desc"])
async def test_pinned_first_then_sort_in_both_directions_across_pages(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, sort: str, order: str
) -> None:
    a = auth_headers(USER_A)
    notes = await seed(api, a)
    expected = expected_order(notes, sort, order)

    whole = await listing(api, a, sort=sort, order=order, limit=100)
    assert [n["id"] for n in whole["items"]] == expected
    assert whole["next_cursor"] is None

    for limit in (1, 2, 3):
        paged = await all_pages(api, a, sort=sort, order=order, limit=limit)
        assert [n["id"] for n in paged] == expected, f"limit={limit}"


async def test_default_order_is_last_modified_newest_first(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    a = auth_headers(USER_A)
    notes = await seed(api, a)
    page = await listing(api, a)
    assert [n["id"] for n in page["items"]] == expected_order(notes, "updated_at", "desc")


async def test_pages_stay_stable_when_a_note_is_saved_between_them(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    a = auth_headers(USER_A)
    notes = await seed(api, a)
    first = await listing(api, a, limit=3)
    # A note from a later page is saved and jumps to the top: it must not appear twice, and
    # nothing else may be skipped.
    later = next(n for n in notes if n["id"] not in {i["id"] for i in first["items"]})
    assert (await save(api, a, later, title=later["title"])).status_code == 200
    rest = await all_pages(api, a, limit=3, cursor=first["next_cursor"])
    seen = [n["id"] for n in first["items"]] + [n["id"] for n in rest]
    assert len(seen) == len(set(seen))
    assert set(seen) | {later["id"]} == {n["id"] for n in notes}


@pytest.mark.parametrize("limit", [0, 101, -1])
async def test_limit_bounds(api: httpx.AsyncClient, auth_headers: AuthHeaders, limit: int) -> None:
    res = await api.get(NOTES, params={"limit": limit}, headers=auth_headers(USER_A))
    assert res.status_code == 422


async def test_default_limit_is_30(api: httpx.AsyncClient, auth_headers: AuthHeaders) -> None:
    a = auth_headers(USER_A)
    for i in range(31):
        await note(api, a, f"n{i:02d}")
    page = await listing(api, a)
    assert len(page["items"]) == 30
    assert page["next_cursor"] is not None
    rest = await listing(api, a, cursor=page["next_cursor"])
    assert len(rest["items"]) == 1
    assert rest["next_cursor"] is None


@pytest.mark.parametrize(
    "params",
    [
        {"sort": "color"},
        {"order": "up"},
        {"cursor": "not-a-cursor"},
        {"cursor": "x" * 513},
        {"tag_id": "nope"},
    ],
)
async def test_invalid_list_parameters_are_422(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, params: dict[str, str]
) -> None:
    res = await api.get(NOTES, params=params, headers=auth_headers(USER_A))
    assert res.status_code == 422
    assert res.json()["error"]["code"] == "VALIDATION_ERROR"


async def test_a_cursor_only_works_for_the_sort_it_was_made_for(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    a = auth_headers(USER_A)
    await seed(api, a)
    page = await listing(api, a, sort="title", order="asc", limit=2)
    res = await api.get(
        NOTES, params={"sort": "updated_at", "cursor": page["next_cursor"]}, headers=a
    )
    assert res.status_code == 422


@pytest.mark.parametrize("change", [{"q": "other"}, {"tag_id": "tag"}])
async def test_a_cursor_only_works_for_the_filter_it_was_made_for(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, change: dict[str, str]
) -> None:
    a = auth_headers(USER_A)
    await seed(api, a)
    page = await listing(api, a, limit=2)
    params = dict(change)
    if "tag_id" in params:
        params["tag_id"] = await tag(api, a, "filter")
    res = await api.get(NOTES, params=params | {"cursor": page["next_cursor"]}, headers=a)
    assert res.status_code == 422
    assert res.json()["error"]["details"]["fields"][0]["field"] == "cursor"


async def test_a_version_1_cursor_is_rejected(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    """Cursors from before the filter fingerprint (version 1) are 422, never misread."""
    import base64
    import json

    a = auth_headers(USER_A)
    await seed(api, a)
    payload = {
        "v": 1,
        "s": "updated_at",
        "o": "desc",
        "p": False,
        "k": "2026-12-01T00:00:00+00:00",
        "i": str(uuid.uuid4()),
    }
    old = base64.urlsafe_b64encode(json.dumps(payload).encode()).rstrip(b"=").decode()
    res = await api.get(NOTES, params={"cursor": old}, headers=a)
    assert res.status_code == 422


# ---------- tag filter ---------------------------------------------------------------------------


async def test_tag_filter_covers_both_groups_and_combines_with_sort(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    a = auth_headers(USER_A)
    work = await tag(api, a, "work")
    other = await tag(api, a, "other")
    pinned = await note(api, a, "b pinned", is_pinned=True, tag_ids=[work])
    plain = await note(api, a, "a plain", tag_ids=[work, other])
    await note(api, a, "untagged")
    await note(api, a, "other only", tag_ids=[other])

    page = await listing(api, a, tag_id=work, sort="title", order="asc")
    assert [n["id"] for n in page["items"]] == [pinned["id"], plain["id"]]
    paged = await all_pages(api, a, tag_id=work, sort="title", order="asc", limit=1)
    assert [n["id"] for n in paged] == [pinned["id"], plain["id"]]


async def test_filtering_by_another_users_tag_shows_nothing(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    a, b = auth_headers(USER_A), auth_headers(USER_B)
    theirs = await tag(api, b, "theirs")
    await note(api, b, "B's note", tag_ids=[theirs])
    await note(api, a, "A's note")
    page = await listing(api, a, tag_id=theirs)
    assert page["items"] == []
    assert page["next_cursor"] is None


async def test_list_items_carry_tags_alphabetically(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    a = auth_headers(USER_A)
    z, m = await tag(api, a, "zeta"), await tag(api, a, "Mu")
    await note(api, a, "tagged", tag_ids=[z, m], color="blue")
    item = (await listing(api, a))["items"][0]
    assert [t["name"] for t in item["tags"]] == ["Mu", "zeta"]
    assert item["color"] == "blue"
    assert "content" not in item
