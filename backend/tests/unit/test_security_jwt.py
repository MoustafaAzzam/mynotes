"""T028 — JWT verification matrix (research R4, backend-spec §12).

Every invalid token yields 401 with the UNAUTHORIZED envelope and no detail about why.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
import uuid
from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest
from fastapi import FastAPI

from app.core.security import CurrentUserDep
from app.main import create_app
from tests.conftest import USER_ID, MockJWKS, TokenFactory, install_jwks, make_settings, new_keypair


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _unsigned(header: dict[str, Any], claims: dict[str, Any]) -> str:
    return f"{_b64(json.dumps(header).encode())}.{_b64(json.dumps(claims).encode())}."


def _base_claims() -> dict[str, Any]:
    now = int(time.time())
    return {
        "iss": "http://supabase.test/auth/v1",
        "aud": "authenticated",
        "sub": str(USER_ID),
        "role": "authenticated",
        "iat": now,
        "exp": now + 3600,
    }


@pytest.fixture
def app(mock_jwks: MockJWKS) -> FastAPI:
    application = create_app(make_settings())
    install_jwks(application, mock_jwks.client())

    # No database in unit tests: nobody has requested deletion unless a test says so.
    async def nobody_pending(_user_id: uuid.UUID) -> bool:
        return False

    application.state.pending_deletions.set_lookup(nobody_pending)

    @application.get("/api/v1/_probe")
    async def probe(user: CurrentUserDep) -> dict[str, str]:
        return {"user_id": str(user.id)}

    return application


@pytest.fixture
async def client(app: FastAPI) -> AsyncIterator[httpx.AsyncClient]:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://api.test") as c:
        yield c


async def _call(client: httpx.AsyncClient, token: str | None) -> httpx.Response:
    headers = {"Authorization": f"Bearer {token}"} if token is not None else {}
    return await client.get("/api/v1/_probe", headers=headers)


def _assert_unauthorized(resp: httpx.Response) -> None:
    assert resp.status_code == 401, resp.text
    body = resp.json()
    assert body["error"]["code"] == "UNAUTHORIZED"
    assert body["error"]["message"] == "Authentication is required."
    assert body["error"]["details"] == {}
    assert body["error"]["request_id"] == resp.headers["x-request-id"]
    assert resp.headers["www-authenticate"] == "Bearer"


async def test_valid_token_is_accepted(client: httpx.AsyncClient, make_token: TokenFactory) -> None:
    resp = await _call(client, make_token())
    assert resp.status_code == 200
    assert resp.json() == {"user_id": str(USER_ID)}


async def test_missing_authorization_header(client: httpx.AsyncClient) -> None:
    _assert_unauthorized(await _call(client, None))


async def test_non_bearer_scheme(client: httpx.AsyncClient, make_token: TokenFactory) -> None:
    resp = await client.get("/api/v1/_probe", headers={"Authorization": f"Basic {make_token()}"})
    _assert_unauthorized(resp)


async def test_expired_token(client: httpx.AsyncClient, make_token: TokenFactory) -> None:
    now = int(time.time())
    _assert_unauthorized(await _call(client, make_token(iat=now - 7200, exp=now - 120)))


async def test_expiry_within_leeway_is_accepted(
    client: httpx.AsyncClient, make_token: TokenFactory
) -> None:
    now = int(time.time())
    resp = await _call(client, make_token(iat=now - 3600, exp=now - 10))
    assert resp.status_code == 200


async def test_not_yet_valid_token(client: httpx.AsyncClient, make_token: TokenFactory) -> None:
    _assert_unauthorized(await _call(client, make_token(nbf=int(time.time()) + 600)))


@pytest.mark.parametrize("garbage", ["abc", "a.b.c", "", "e30.e30.e30", "Bearer"])
async def test_malformed_token(client: httpx.AsyncClient, garbage: str) -> None:
    _assert_unauthorized(await _call(client, garbage))


async def test_bad_signature(client: httpx.AsyncClient, make_token: TokenFactory) -> None:
    impostor = new_keypair(kid="test-key-1")  # same kid, different private key
    _assert_unauthorized(await _call(client, make_token(key=impostor)))


async def test_tampered_payload(client: httpx.AsyncClient, make_token: TokenFactory) -> None:
    header, _payload, sig = make_token().split(".")
    forged = _b64(json.dumps({**_base_claims(), "sub": str(uuid.uuid4())}).encode())
    _assert_unauthorized(await _call(client, f"{header}.{forged}.{sig}"))


async def test_unknown_kid_refetches_once_then_rejects(
    client: httpx.AsyncClient, make_token: TokenFactory, mock_jwks: MockJWKS
) -> None:
    await _call(client, make_token())  # warm the cache
    assert mock_jwks.fetches == 1
    stranger = new_keypair(kid="rotated-away")
    _assert_unauthorized(await _call(client, make_token(key=stranger)))
    assert mock_jwks.fetches == 2  # exactly one forced refetch


async def test_rotated_key_is_picked_up_by_refetch(
    client: httpx.AsyncClient, make_token: TokenFactory, mock_jwks: MockJWKS
) -> None:
    await _call(client, make_token())
    new_key = new_keypair(kid="test-key-2")
    mock_jwks.keys.append(new_key)
    resp = await _call(client, make_token(key=new_key))
    assert resp.status_code == 200


async def test_wrong_issuer(client: httpx.AsyncClient, make_token: TokenFactory) -> None:
    _assert_unauthorized(await _call(client, make_token(iss="https://evil.example/auth/v1")))


async def test_wrong_audience(client: httpx.AsyncClient, make_token: TokenFactory) -> None:
    _assert_unauthorized(await _call(client, make_token(aud="anon")))


async def test_alg_none_is_rejected(client: httpx.AsyncClient) -> None:
    token = _unsigned({"alg": "none", "typ": "JWT", "kid": "test-key-1"}, _base_claims())
    _assert_unauthorized(await _call(client, token))


async def test_hs256_with_public_key_as_secret_is_rejected(
    client: httpx.AsyncClient, mock_jwks: MockJWKS
) -> None:
    # Classic algorithm-confusion attack: HMAC-sign with the public key material.
    header = {"alg": "HS256", "typ": "JWT", "kid": "test-key-1"}
    signing_input = (
        f"{_b64(json.dumps(header).encode())}.{_b64(json.dumps(_base_claims()).encode())}"
    )
    secret = json.dumps(mock_jwks.keys[0].public_jwk).encode()
    sig = _b64(hmac.new(secret, signing_input.encode(), hashlib.sha256).digest())
    _assert_unauthorized(await _call(client, f"{signing_input}.{sig}"))


async def test_missing_sub(client: httpx.AsyncClient, make_token: TokenFactory) -> None:
    _assert_unauthorized(await _call(client, make_token(drop=("sub",))))


async def test_non_uuid_sub(client: httpx.AsyncClient, make_token: TokenFactory) -> None:
    _assert_unauthorized(await _call(client, make_token(sub="not-a-uuid")))


@pytest.mark.parametrize("role", ["anon", "service_role", ""])
async def test_role_not_authenticated(
    client: httpx.AsyncClient, make_token: TokenFactory, role: str
) -> None:
    _assert_unauthorized(await _call(client, make_token(role=role)))


async def test_missing_exp(client: httpx.AsyncClient, make_token: TokenFactory) -> None:
    _assert_unauthorized(await _call(client, make_token(drop=("exp",))))


async def test_missing_kid(client: httpx.AsyncClient, make_token: TokenFactory) -> None:
    _assert_unauthorized(await _call(client, make_token(kid="")))


async def test_pending_deletion_user_is_rejected(
    app: FastAPI, client: httpx.AsyncClient, make_token: TokenFactory
) -> None:
    async def lookup(user_id: uuid.UUID) -> bool:
        return user_id == USER_ID

    app.state.pending_deletions.set_lookup(lookup)
    resp = await _call(client, make_token())
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "ACCOUNT_DELETED"


async def test_jwks_outage_is_503_not_401(
    client: httpx.AsyncClient, make_token: TokenFactory, mock_jwks: MockJWKS
) -> None:
    mock_jwks.fail = True
    resp = await _call(client, make_token())
    assert resp.status_code == 503
    assert resp.json()["error"]["code"] == "SERVICE_UNAVAILABLE"
