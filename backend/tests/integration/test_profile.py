"""T124 — the profile over HTTP against the local stack (FR-PROFILE-01..05; contracts
`getProfile`, `updateProfile`, `putAvatar`, `deleteAvatar`; data-model "app.profiles").

Avatars really reach the local `profile-avatars` bucket as the signed-in user, so the bucket
policies are exercised too. Each test starts and ends with the seeded names, no avatar, no
avatar objects and no avatar cleanup jobs for users A and B.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
import jwt
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine
from structlog.testing import capture_logs

from app.integrations.supabase.storage import StorageClient, StorageError
from app.jobs.service_db import create_service_engine
from app.main import create_app
from tests.integration.conftest import (
    USER_A,
    USER_B,
    AuthHeaders,
    MintToken,
    _local_settings,
)

pytestmark = [pytest.mark.integration, pytest.mark.usefixtures("clean_profiles")]

PROFILE = "/api/v1/profile"
AVATAR = "/api/v1/profile/avatar"
BUCKET = "profile-avatars"
OWNER_URL = "postgresql+asyncpg://postgres:postgres@127.0.0.1:54322/postgres"

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR" + b"\x00" * 64
JPEG = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01" + b"\x00" * 64
WEBP = b"RIFF" + (80).to_bytes(4, "little") + b"WEBPVP8 " + b"\x00" * 72
GIF = b"GIF89a" + b"\x01\x00\x01\x00\x00\x00\x00" + b"\x00" * 32
EXE = b"MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00\xff\xff" + b"\x00" * 64
SEEDED_NAMES = {USER_A: "User A", USER_B: "User B"}


# --- fixtures -----------------------------------------------------------------------------------


@pytest.fixture
async def owner() -> AsyncIterator[AsyncEngine]:
    """The database owner, to look behind RLS (rows, jobs, stored objects)."""
    eng = create_service_engine(OWNER_URL)
    yield eng
    await eng.dispose()


async def _clean(owner: AsyncEngine) -> None:
    users = {"a": USER_A, "b": USER_B}
    async with owner.begin() as conn:
        await conn.execute(text("select set_config('storage.allow_delete_query', 'true', true)"))
        await conn.execute(
            text(
                "delete from storage.objects"
                " where bucket_id = :bucket and (storage.foldername(name))[1] in (:a, :b)"
            ),
            {"bucket": BUCKET, "a": str(USER_A), "b": str(USER_B)},
        )
        for user_id, name in SEEDED_NAMES.items():
            # Self-heal tests delete a profile; put it back as the auth trigger made it.
            await conn.execute(
                text(
                    "insert into app.profiles (id, display_name) values (:id, :name)"
                    " on conflict (id) do update set display_name = excluded.display_name,"
                    " avatar_path = null"
                ),
                {"id": user_id, "name": name},
            )
        await conn.execute(
            text(
                "delete from app.storage_cleanup_jobs"
                " where bucket_id = 'profile-avatars' and user_id in (:a, :b)"
            ),
            users,
        )


@pytest.fixture
async def clean_profiles(owner: AsyncEngine) -> AsyncIterator[None]:
    await _clean(owner)
    yield
    await _clean(owner)


# --- helpers ------------------------------------------------------------------------------------


async def _put_avatar(
    api: httpx.AsyncClient,
    headers: dict[str, str],
    data: bytes = PNG,
    name: str = "me.png",
    content_type: str = "image/png",
) -> httpx.Response:
    return await api.put(AVATAR, files={"file": (name, data, content_type)}, headers=headers)


async def _profile_row(owner: AsyncEngine, user_id: uuid.UUID) -> Any:
    async with owner.connect() as conn:
        return (
            await conn.execute(
                text("select display_name, avatar_path from app.profiles where id = :id"),
                {"id": user_id},
            )
        ).one_or_none()


async def _object_names(owner: AsyncEngine, user_id: uuid.UUID) -> list[str]:
    async with owner.connect() as conn:
        rows = await conn.execute(
            text("select name from storage.objects where bucket_id = :b and name like :p"),
            {"b": BUCKET, "p": f"{user_id}/%"},
        )
        return sorted(r.name for r in rows)


async def _avatar_jobs(owner: AsyncEngine, user_id: uuid.UUID) -> dict[str, float]:
    """Pending avatar jobs: object path → seconds until due."""
    async with owner.connect() as conn:
        rows = await conn.execute(
            text(
                "select object_path, extract(epoch from next_attempt_at - now()) as due_s"
                " from app.storage_cleanup_jobs"
                " where bucket_id = 'profile-avatars' and user_id = :u and status = 'pending'"
            ),
            {"u": user_id},
        )
        return {r.object_path: float(r.due_s) for r in rows}


def _signed_lifetime(url: str) -> int:
    token = parse_qs(urlparse(url).query)["token"][0]
    claims = jwt.decode(token, options={"verify_signature": False})
    return int(claims["exp"]) - int(claims["iat"])


# --- GET /profile -------------------------------------------------------------------------------


async def test_get_returns_the_profile_with_the_email_from_the_token(
    api: httpx.AsyncClient, mint_token: MintToken
) -> None:
    token = mint_token(USER_A, email="someone@example.com")
    res = await api.get(PROFILE, headers={"Authorization": f"Bearer {token}"})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["id"] == str(USER_A)
    assert body["email"] == "someone@example.com"
    assert body["display_name"] == "User A"
    assert body["avatar_url"] is None
    assert body["created_at"]
    assert set(body) == {"id", "email", "display_name", "avatar_url", "created_at"}


async def test_get_self_heals_a_missing_profile(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, owner: AsyncEngine
) -> None:
    async with owner.begin() as conn:
        await conn.execute(text("delete from app.profiles where id = :id"), {"id": USER_A})
    res = await api.get(PROFILE, headers=auth_headers(USER_A))
    assert res.status_code == 200, res.text
    assert res.json()["display_name"] is None
    assert (await _profile_row(owner, USER_A)) is not None


async def test_profile_needs_a_signed_in_user(api: httpx.AsyncClient) -> None:
    assert (await api.get(PROFILE)).status_code == 401
    assert (await api.patch(PROFILE, json={"display_name": "x"})).status_code == 401
    assert (await api.put(AVATAR, files={"file": ("me.png", PNG, "image/png")})).status_code == 401
    assert (await api.delete(AVATAR)).status_code == 401


async def test_each_user_sees_only_their_own_profile(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    assert (await _put_avatar(api, auth_headers(USER_A))).status_code == 200
    res = await api.get(PROFILE, headers=auth_headers(USER_B))
    assert res.json()["id"] == str(USER_B)
    assert res.json()["display_name"] == "User B"
    assert res.json()["avatar_url"] is None


# --- PATCH /profile -----------------------------------------------------------------------------


async def test_patch_trims_and_saves_the_display_name(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    a = auth_headers(USER_A)
    res = await api.patch(PROFILE, json={"display_name": "  Mostafa  "}, headers=a)
    assert res.status_code == 200, res.text
    assert res.json()["display_name"] == "Mostafa"
    assert (await api.get(PROFILE, headers=a)).json()["display_name"] == "Mostafa"


async def test_patch_keeps_arabic_names_and_normalizes_to_nfc(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    res = await api.patch(
        PROFILE, json={"display_name": "مصطفى Café"}, headers=auth_headers(USER_A)
    )
    assert res.status_code == 200, res.text
    assert res.json()["display_name"] == "مصطفى Café"


async def test_patch_null_clears_the_display_name(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, owner: AsyncEngine
) -> None:
    res = await api.patch(PROFILE, json={"display_name": None}, headers=auth_headers(USER_A))
    assert res.status_code == 200, res.text
    assert res.json()["display_name"] is None
    assert (await _profile_row(owner, USER_A)).display_name is None


@pytest.mark.parametrize(
    "body",
    [
        {"display_name": ""},
        {"display_name": "   "},
        {"display_name": "​"},
        {"display_name": "x" * 81},
        {"display_name": 5},
        {},
        {"display_name": "Ok", "avatar_path": "x"},
    ],
    ids=["empty", "blank", "invisible", "too-long", "not-a-string", "missing", "extra-field"],
)
async def test_patch_rejects_invalid_names(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, owner: AsyncEngine, body: dict[str, Any]
) -> None:
    res = await api.patch(PROFILE, json=body, headers=auth_headers(USER_A))
    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "VALIDATION_ERROR"
    assert (await _profile_row(owner, USER_A)).display_name == "User A"


async def test_patch_accepts_exactly_80_characters(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    res = await api.patch(PROFILE, json={"display_name": "x" * 80}, headers=auth_headers(USER_A))
    assert res.status_code == 200, res.text


async def test_patch_self_heals_a_missing_profile(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, owner: AsyncEngine
) -> None:
    async with owner.begin() as conn:
        await conn.execute(text("delete from app.profiles where id = :id"), {"id": USER_A})
    res = await api.patch(PROFILE, json={"display_name": "Back"}, headers=auth_headers(USER_A))
    assert res.status_code == 200, res.text
    assert (await _profile_row(owner, USER_A)).display_name == "Back"


# --- PUT /profile/avatar ------------------------------------------------------------------------


async def test_put_avatar_stores_it_and_returns_a_60_second_url(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, owner: AsyncEngine
) -> None:
    a = auth_headers(USER_A)
    res = await _put_avatar(api, a)
    assert res.status_code == 200, res.text
    url = res.json()["avatar_url"]
    assert url and _signed_lifetime(url) == 60

    row = await _profile_row(owner, USER_A)
    parts = row.avatar_path.split("/")
    assert parts[0] == str(USER_A) and uuid.UUID(parts[1]) and parts[2] == "me.png"
    assert await _object_names(owner, USER_A) == [row.avatar_path]
    async with httpx.AsyncClient() as http:
        image = await http.get(url)
    assert image.status_code == 200 and image.content == PNG

    # The new object was reserved before the upload; once it is the avatar the reservation is
    # used up (due now, so it allows no further upload). The worker then completes it without
    # deleting the object, because it is the current avatar.
    jobs = await _avatar_jobs(owner, USER_A)
    assert set(jobs) == {row.avatar_path}
    assert jobs[row.avatar_path] <= 0

    again = await api.get(PROFILE, headers=a)
    assert again.json()["avatar_url"] and _signed_lifetime(again.json()["avatar_url"]) == 60


@pytest.mark.parametrize(
    ("data", "name", "declared"),
    [(JPEG, "me.jpg", "image/jpeg"), (WEBP, "me.webp", "image/webp")],
    ids=["jpeg", "webp"],
)
async def test_put_avatar_accepts_jpeg_and_webp(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, data: bytes, name: str, declared: str
) -> None:
    res = await _put_avatar(api, auth_headers(USER_A), data=data, name=name, content_type=declared)
    assert res.status_code == 200, res.text


async def test_replacing_the_avatar_queues_the_old_object(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, owner: AsyncEngine
) -> None:
    a = auth_headers(USER_A)
    assert (await _put_avatar(api, a)).status_code == 200
    first = (await _profile_row(owner, USER_A)).avatar_path
    assert (
        await _put_avatar(api, a, data=JPEG, name="new.jpg", content_type="image/jpeg")
    ).status_code == 200
    second = (await _profile_row(owner, USER_A)).avatar_path
    assert second != first and second.endswith("/new.jpg")
    jobs = await _avatar_jobs(owner, USER_A)
    assert jobs[first] <= 1  # the replaced object is due at once
    assert jobs[second] <= 1  # the new avatar's reservation is used up


@pytest.mark.parametrize(
    ("data", "name", "declared"),
    [
        (EXE, "me.png", "image/png"),
        (PNG, "me.png", "image/jpeg"),
        (GIF, "me.gif", "image/gif"),
        (b"%PDF-1.7\n" + b"\x00" * 32, "me.pdf", "application/pdf"),
        (b"<svg xmlns='http://www.w3.org/2000/svg'/>", "me.svg", "image/svg+xml"),
        (b"", "me.png", "image/png"),
    ],
    ids=["renamed-exe", "declared-mismatch", "gif", "pdf", "svg", "empty"],
)
async def test_put_avatar_rejects_other_types_with_415(
    api: httpx.AsyncClient,
    auth_headers: AuthHeaders,
    owner: AsyncEngine,
    data: bytes,
    name: str,
    declared: str,
) -> None:
    res = await _put_avatar(api, auth_headers(USER_A), data=data, name=name, content_type=declared)
    assert res.status_code == 415, res.text
    assert res.json()["error"]["code"] == "UNSUPPORTED_MEDIA_TYPE"
    assert (await _profile_row(owner, USER_A)).avatar_path is None
    assert await _object_names(owner, USER_A) == []
    assert await _avatar_jobs(owner, USER_A) == {}


async def test_put_avatar_over_the_limit_is_413(mint_token: MintToken, owner: AsyncEngine) -> None:
    app = create_app(_local_settings(avatar_max_bytes=1024))
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    try:
        async with httpx.AsyncClient(transport=transport, base_url="http://api.test") as client:
            res = await client.put(
                AVATAR,
                files={"file": ("me.png", PNG + b"\x00" * 1024, "image/png")},
                headers={"Authorization": f"Bearer {mint_token(USER_A)}"},
            )
    finally:
        await app.state.jwks.aclose()
        await app.state.engine.dispose()
    assert res.status_code == 413, res.text
    assert res.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"
    assert await _object_names(owner, USER_A) == []


async def test_default_avatar_limit_is_2_mib(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, owner: AsyncEngine
) -> None:
    big = PNG + b"\x00" * (2 * 1024 * 1024 - len(PNG) + 1)
    res = await _put_avatar(api, auth_headers(USER_A), data=big)
    assert res.status_code == 413, res.text
    assert (await _profile_row(owner, USER_A)).avatar_path is None


async def test_a_storage_failure_keeps_the_old_avatar_and_queues_the_new_path(
    api: httpx.AsyncClient, api_app: FastAPI, auth_headers: AuthHeaders, owner: AsyncEngine
) -> None:
    a = auth_headers(USER_A)
    assert (await _put_avatar(api, a)).status_code == 200
    before = (await _profile_row(owner, USER_A)).avatar_path

    def broken(token: str) -> StorageClient:
        transport = httpx.MockTransport(lambda _req: httpx.Response(503))
        return StorageClient.for_user("http://storage.test", "pk", token, transport=transport)

    api_app.state.storage_for_user = broken
    res = await _put_avatar(api, a, data=JPEG, name="new.jpg", content_type="image/jpeg")
    assert res.status_code == 503, res.text
    assert (await _profile_row(owner, USER_A)).avatar_path == before
    jobs = await _avatar_jobs(owner, USER_A)
    # The current avatar's reservation plus the failed upload's path (in case Storage kept it).
    assert len(jobs) == 2 and any(p.endswith("/new.jpg") for p in jobs)


# --- DELETE /profile/avatar ---------------------------------------------------------------------


async def test_delete_avatar_clears_it_and_queues_the_object(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, owner: AsyncEngine
) -> None:
    a = auth_headers(USER_A)
    assert (await _put_avatar(api, a)).status_code == 200
    path = (await _profile_row(owner, USER_A)).avatar_path

    res = await api.delete(AVATAR, headers=a)
    assert res.status_code == 200, res.text
    assert res.json()["avatar_url"] is None
    assert (await _profile_row(owner, USER_A)).avatar_path is None
    assert (await _avatar_jobs(owner, USER_A))[path] <= 1
    assert (await api.get(PROFILE, headers=a)).json()["avatar_url"] is None


async def test_delete_avatar_without_one_is_a_no_op(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, owner: AsyncEngine
) -> None:
    res = await api.delete(AVATAR, headers=auth_headers(USER_A))
    assert res.status_code == 200, res.text
    assert res.json()["avatar_url"] is None
    assert await _avatar_jobs(owner, USER_A) == {}


async def test_another_user_cannot_touch_my_avatar(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, owner: AsyncEngine
) -> None:
    assert (await _put_avatar(api, auth_headers(USER_A))).status_code == 200
    mine = (await _profile_row(owner, USER_A)).avatar_path
    b = auth_headers(USER_B)
    assert (await api.delete(AVATAR, headers=b)).status_code == 200
    assert (await _put_avatar(api, b)).status_code == 200
    assert (await _profile_row(owner, USER_A)).avatar_path == mine
    assert (await _profile_row(owner, USER_B)).avatar_path.startswith(f"{USER_B}/")
    assert await _object_names(owner, USER_A) == [mine]


async def test_storage_refuses_an_avatar_upload_that_skipped_the_api(
    api_app: FastAPI, mint_token: MintToken, owner: AsyncEngine
) -> None:
    """US6 review: the bucket accepts only paths the API reserved, so a user's own token cannot
    store unchecked (and never cleaned up) files in their avatar folder."""
    path = f"{USER_A}/{uuid.uuid4()}/direct.png"
    storage: StorageClient = api_app.state.storage_for_user(mint_token(USER_A))
    async with storage:
        with pytest.raises(StorageError) as raised:
            await storage.upload_object(BUCKET, path, PNG, "image/png")
    assert raised.value.code in {"STORAGE_AUTH", "STORAGE_4XX"}
    assert await _object_names(owner, USER_A) == []


async def test_a_missing_current_avatar_raises_an_alert(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, owner: AsyncEngine
) -> None:
    """US6 review round 2: a profile pointing at a deleted object is inconsistent data, so it
    alerts (a missing object that is no longer the avatar is a normal race and does not)."""
    gone = f"{USER_A}/{uuid.uuid4()}/gone.png"
    async with owner.begin() as conn:
        await conn.execute(
            text("update app.profiles set avatar_path = :p where id = :u"), {"p": gone, "u": USER_A}
        )
    with capture_logs() as logs:
        res = await api.get(PROFILE, headers=auth_headers(USER_A))
    assert res.status_code == 200 and res.json()["avatar_url"] is None
    (event,) = [e for e in logs if e["event"] == "avatar_sign_failed"]
    assert event["code"] == "STORAGE_NOT_FOUND" and event["alert"] is True
