"""Regression tests for the Phase 2 review findings (docs/reports/review-phase2.md)."""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
from sqlalchemy.exc import OperationalError

from app.api import deps
from app.api.deps import UserTx
from app.core.security import PendingDeletionCache
from app.integrations.supabase.jwks import JWKSClient, JWKSUnavailable
from app.main import create_app
from tests.conftest import (
    JWKS_URL,
    MockJWKS,
    TokenFactory,
    install_jwks,
    make_settings,
    new_keypair,
)


class Body(BaseModel):
    title: str


@pytest.fixture
def app(mock_jwks: MockJWKS) -> FastAPI:
    application = create_app(make_settings(json_body_max_bytes=1024))
    install_jwks(application, mock_jwks.client())

    @application.post("/api/v1/_json")
    async def json_route(body: Body) -> dict[str, int]:
        return {"len": len(body.title)}

    @application.get("/api/v1/_http/{status}")
    async def http_status(status: int) -> None:
        raise HTTPException(status_code=status)

    @application.get("/api/v1/_crash")
    async def crash() -> None:
        raise RuntimeError("boom")

    @application.post("/api/v1/_tx")
    async def tx_route(conn: UserTx) -> dict[str, bool]:
        return {"written": True}

    return application


@pytest.fixture
async def client(app: FastAPI) -> AsyncIterator[httpx.AsyncClient]:
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://api.test") as c:
        yield c


# ---- Finding 1: chunked / understated bodies over the cap → 413, not 500 ------------------


async def test_chunked_body_over_cap_is_413(client: httpx.AsyncClient) -> None:
    async def chunks() -> AsyncIterator[bytes]:
        yield b'{"title":"'
        for _ in range(10):
            yield b"x" * 500
        yield b'"}'

    resp = await client.post(
        "/api/v1/_json", content=chunks(), headers={"content-type": "application/json"}
    )
    assert resp.status_code == 413
    assert resp.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"


# ---- Finding 3: claiming multipart does not bypass the JSON cap ---------------------------


async def test_multipart_content_type_on_json_route_is_capped(client: httpx.AsyncClient) -> None:
    resp = await client.post(
        "/api/v1/_json",
        content=b"x" * 5000,
        headers={"content-type": "multipart/form-data; boundary=zzz"},
    )
    assert resp.status_code == 413


def test_upload_routes_get_the_upload_cap(app: FastAPI) -> None:
    from app.core.security import MULTIPART_OVERHEAD_BYTES, BodySizeLimitMiddleware

    mw = BodySizeLimitMiddleware(app, max_bytes=1024, upload_max_bytes=10_000)
    assert mw._limit_for({"method": "POST", "path": "/api/v1/attachments"}) == (
        10_000 + MULTIPART_OVERHEAD_BYTES
    )
    assert mw._limit_for({"method": "PUT", "path": "/api/v1/profile/avatar"}) > 1024
    assert mw._limit_for({"method": "PATCH", "path": "/api/v1/profile"}) == 1024
    assert mw._limit_for({"method": "POST", "path": "/api/v1/notes"}) == 1024


# ---- Finding 2: unlisted 4xx stays a client error ------------------------------------------


@pytest.mark.parametrize("status", [400, 406, 408, 418])
async def test_unlisted_4xx_maps_to_422(client: httpx.AsyncClient, status: int) -> None:
    resp = await client.get(f"/api/v1/_http/{status}")
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "VALIDATION_ERROR"


async def test_unlisted_5xx_maps_to_500(client: httpx.AsyncClient) -> None:
    resp = await client.get("/api/v1/_http/502")
    assert resp.status_code == 500
    assert resp.json()["error"]["code"] == "INTERNAL_ERROR"


# ---- Finding 4: a failing COMMIT produces 503 before the response is sent -------------------


async def test_commit_failure_returns_503_not_200(
    client: httpx.AsyncClient, make_token: TokenFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    @asynccontextmanager
    async def failing_commit(*_args: Any, **_kwargs: Any) -> AsyncIterator[object]:
        yield object()
        raise OperationalError("COMMIT", {}, Exception("connection lost"))

    monkeypatch.setattr(deps, "user_transaction", failing_commit)
    resp = await client.post("/api/v1/_tx", headers={"Authorization": f"Bearer {make_token()}"})
    assert resp.status_code == 503, resp.text
    assert resp.json()["error"]["code"] == "SERVICE_UNAVAILABLE"


# ---- Finding 7: unhandled 500s carry CORS + security headers ---------------------------------


async def test_unhandled_500_is_readable_cross_origin(client: httpx.AsyncClient) -> None:
    resp = await client.get("/api/v1/_crash", headers={"Origin": "http://localhost:3000"})
    assert resp.status_code == 500
    assert resp.headers.get("access-control-allow-origin") == "http://localhost:3000"
    assert resp.headers.get("x-content-type-options") == "nosniff"
    assert resp.json()["error"]["request_id"] == resp.headers["x-request-id"]


# ---- Findings 5 + 6: JWKS refetch limiting and stale-while-error ---------------------------


def _client_for(mock: MockJWKS, **kwargs: Any) -> JWKSClient:
    return JWKSClient(
        JWKS_URL,
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(mock.handler)),
        max_attempts=1,
        **kwargs,
    )


async def test_concurrent_unknown_kids_trigger_one_refetch() -> None:
    mock = MockJWKS(keys=[new_keypair()])
    jwks = _client_for(mock, min_refetch_interval=30.0)
    await jwks.refresh()
    assert mock.fetches == 1
    jwks._attempted_at -= 31  # type: ignore[operator]  # the last fetch is now 31 s old
    results = await asyncio.gather(*(jwks.get_signing_key(f"bogus-{i}") for i in range(50)))
    assert all(r is None for r in results)
    assert mock.fetches == 2  # one forced refetch, not 50


async def test_failed_refetch_is_rate_limited_too() -> None:
    mock = MockJWKS(keys=[new_keypair()])
    jwks = _client_for(mock, min_refetch_interval=30.0)
    await jwks.refresh()
    jwks._attempted_at -= 31  # type: ignore[operator]
    mock.fail = True
    for i in range(5):
        assert await jwks.get_signing_key(f"bogus-{i}") is None
    assert mock.fetches == 2


async def test_stale_keys_are_served_when_refresh_fails() -> None:
    key = new_keypair()
    mock = MockJWKS(keys=[key])
    jwks = _client_for(mock, ttl=0.0, min_refetch_interval=0.0)
    await jwks.refresh()
    mock.fail = True
    found = await jwks.get_signing_key(key.kid)  # cache is stale (ttl 0) and fetch fails
    assert found is not None


async def test_no_cached_keys_and_fetch_fails_raises() -> None:
    mock = MockJWKS(keys=[new_keypair()], fail=True)
    jwks = _client_for(mock)
    with pytest.raises(JWKSUnavailable):
        await jwks.get_signing_key("any")


# ---- Finding 10: eviction never forgets a pending deletion --------------------------------


async def test_pending_mark_survives_cache_eviction() -> None:
    async def nobody(_uid: uuid.UUID) -> bool:
        return False

    cache = PendingDeletionCache(lookup=nobody)
    cache.MAX_ENTRIES = 5  # type: ignore[misc]
    doomed = uuid.uuid4()
    cache.mark_pending(doomed)
    for _ in range(20):
        await cache.is_pending(uuid.uuid4())
    assert await cache.is_pending(doomed) is True
