"""T083 — search by title and body, any script, plain matching (FR-SEARCH-01; research R12;
quickstart "US3 Arabic search").
"""

from __future__ import annotations

from typing import Any

import httpx
import pytest

from tests.integration.conftest import USER_A, USER_B, AuthHeaders, save_body

pytestmark = [pytest.mark.integration, pytest.mark.usefixtures("clean_notes")]

NOTES = "/api/v1/notes"


async def note(api: httpx.AsyncClient, headers: dict[str, str], title: str, body: str) -> str:
    res = await api.post(NOTES, json=save_body(title, body), headers=headers)
    assert res.status_code == 201, res.text
    return str(res.json()["id"])


async def search(
    api: httpx.AsyncClient, headers: dict[str, str], q: str, **params: Any
) -> set[str]:
    res = await api.get(NOTES, params={"q": q, "limit": 100} | params, headers=headers)
    assert res.status_code == 200, res.text
    return {n["id"] for n in res.json()["items"]}


@pytest.fixture
async def corpus(api: httpx.AsyncClient, auth_headers: AuthHeaders) -> dict[str, str]:
    a = auth_headers(USER_A)
    return {
        "meeting_ar": await note(api, a, "ملاحظات الاجتماع", "جدول الأعمال"),
        "meeting_mixed": await note(api, a, "Meeting ملخص", "Agenda for Monday"),
        "review": await note(api, a, "Review", "مُرَاجَعَة الخطة"),
        "groceries": await note(api, a, "Groceries", "Milk, eggs and BREAD"),
        "percent": await note(api, a, "Discount", "Save 50% today"),
        "underscore": await note(api, a, "snake_case names", "a_b"),
        "backslash": await note(api, a, "Paths", "C:\\temp\\file"),
    }


@pytest.mark.parametrize(
    ("q", "expected"),
    [
        ("الاجتماع", {"meeting_ar"}),
        ("ملخص", {"meeting_mixed"}),
        ("meet", {"meeting_mixed"}),
        ("MEETING", {"meeting_mixed"}),
        ("bread", {"groceries"}),
        ("Agenda for", {"meeting_mixed"}),
        ("الأعمال", {"meeting_ar"}),
        ("مُرَاجَعَة", {"review"}),
        # Plain matching: without the diacritics it does not match (research R12).
        ("مراجعة", set()),
        ("50%", {"percent"}),
        ("%", {"percent"}),
        ("_", {"underscore"}),
        ("e_c", {"underscore"}),  # "_" is literal: "ke_ca" matches, "eXc" would not
        ("\\temp", {"backslash"}),
        ("nothing like this", set()),
    ],
)
async def test_search_matches_title_and_body_literally(
    api: httpx.AsyncClient,
    auth_headers: AuthHeaders,
    corpus: dict[str, str],
    q: str,
    expected: set[str],
) -> None:
    found = await search(api, auth_headers(USER_A), q)
    assert found == {corpus[k] for k in expected}


async def test_underscore_is_not_a_wildcard(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    a = auth_headers(USER_A)
    await note(api, a, "abc", "nothing special")
    assert await search(api, a, "a_c") == set()


async def test_blank_query_lists_everything(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, corpus: dict[str, str]
) -> None:
    assert await search(api, auth_headers(USER_A), "   ") == set(corpus.values())


async def test_search_never_returns_another_users_notes(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, corpus: dict[str, str]
) -> None:
    b = auth_headers(USER_B)
    mine = await note(api, b, "Meeting of B", "الاجتماع")
    assert await search(api, b, "meet") == {mine}
    assert await search(api, b, "الاجتماع") == {mine}
    assert mine not in await search(api, auth_headers(USER_A), "meet")


async def test_search_combines_with_pinned_first_and_paging(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    a = auth_headers(USER_A)
    ids = [await note(api, a, f"trip {i}", "packing list") for i in range(5)]
    pinned = ids[1]
    current = (await api.get(f"{NOTES}/{pinned}", headers=a)).json()
    body = save_body(current["title"], "packing list", is_pinned=True)
    res = await api.patch(f"{NOTES}/{pinned}", json=body, headers=a | {"If-Match": '"1"'})
    assert res.status_code == 200
    await note(api, a, "unrelated", "nothing")

    first = (await api.get(NOTES, params={"q": "packing", "limit": 2}, headers=a)).json()
    assert first["items"][0]["id"] == pinned
    rest = (
        await api.get(
            NOTES, params={"q": "packing", "limit": 10, "cursor": first["next_cursor"]}, headers=a
        )
    ).json()
    assert {n["id"] for n in first["items"] + rest["items"]} == set(ids)


async def test_body_text_in_decomposed_form_is_found(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    """Text pasted in NFD (e + combining acute) matches an NFC query, as titles do (US3 review)."""
    a = auth_headers(USER_A)
    nfd = "cafe" + chr(0x301)
    found = await note(api, a, "Menu", f"the {nfd} on the corner")
    assert await search(api, a, "caf" + chr(0xE9)) == {found}
    assert await search(api, a, nfd) == {found}


async def test_query_length_limit(api: httpx.AsyncClient, auth_headers: AuthHeaders) -> None:
    a = auth_headers(USER_A)
    ok = await api.get(NOTES, params={"q": "ع" * 200}, headers=a)
    assert ok.status_code == 200
    too_long = await api.get(NOTES, params={"q": "ع" * 201}, headers=a)
    assert too_long.status_code == 422
