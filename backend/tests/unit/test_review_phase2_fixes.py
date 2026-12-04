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
        # The kid can't be confirmed while the auth server is down: an outage (→ 503),
        # never a silent "unknown key" (→ 401, which would sign the user out).
        with pytest.raises(JWKSUnavailable):
            await jwks.get_signing_key(f"bogus-{i}")
    assert mock.fetches == 2


async def test_stale_keys_are_served_when_refresh_fails() -> None:
    key = new_keypair()
    mock = MockJWKS(keys=[key])
    jwks = _client_for(mock, ttl=0.0, max_stale=60.0, min_refetch_interval=0.0)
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


# ---- Re-review: outage vs. unknown kid, cold-start throttling, max staleness, race ----------


async def test_unknown_kid_during_outage_is_503_at_the_api(
    app: FastAPI, client: httpx.AsyncClient, make_token: TokenFactory, mock_jwks: MockJWKS
) -> None:
    # Warm the cache with the current key, then the auth server goes down and a token signed
    # by a newly rotated key arrives: that is an outage (503), not a bad token (401).
    await app.state.jwks.refresh()
    mock_jwks.fail = True
    app.state.jwks._attempted_at -= 31  # the warm-up fetch is now outside the refetch interval
    rotated = new_keypair(kid="rotated-in")
    resp = await client.post(
        "/api/v1/_tx", headers={"Authorization": f"Bearer {make_token(key=rotated)}"}
    )
    assert resp.status_code == 503
    assert resp.json()["error"]["code"] == "SERVICE_UNAVAILABLE"


async def test_cold_start_outage_is_throttled() -> None:
    mock = MockJWKS(keys=[new_keypair()], fail=True)
    jwks = _client_for(mock, min_refetch_interval=30.0)
    results = await asyncio.gather(
        *(jwks.get_signing_key("any") for _ in range(20)), return_exceptions=True
    )
    assert all(isinstance(r, JWKSUnavailable) for r in results)
    assert mock.fetches == 1  # one attempt per interval, even with nothing cached


async def test_stale_keys_expire_after_max_stale() -> None:
    key = new_keypair()
    mock = MockJWKS(keys=[key])
    jwks = _client_for(mock, ttl=0.0, max_stale=0.0, min_refetch_interval=0.0)
    await jwks.refresh()
    mock.fail = True
    with pytest.raises(JWKSUnavailable):
        await jwks.get_signing_key(key.kid)
    assert jwks.is_warm is False


async def test_mark_pending_during_lookup_is_not_overwritten() -> None:
    gate = asyncio.Event()

    async def slow_lookup(_uid: uuid.UUID) -> bool:
        await gate.wait()
        return False  # stale answer: read before the deletion committed

    cache = PendingDeletionCache(lookup=slow_lookup)
    user = uuid.uuid4()
    task = asyncio.create_task(cache.is_pending(user))
    await asyncio.sleep(0)
    cache.mark_pending(user)
    gate.set()
    assert await task is True
    assert await cache.is_pending(user) is True


async def test_cache_stays_bounded_when_full_of_pending_marks() -> None:
    async def nobody(_uid: uuid.UUID) -> bool:
        return False

    cache = PendingDeletionCache(lookup=nobody)
    cache.MAX_ENTRIES = 3  # type: ignore[misc]
    for _ in range(3):
        cache.mark_pending(uuid.uuid4())
    marked = list(cache._marked)
    for _ in range(10):
        assert await cache.is_pending(uuid.uuid4()) is False
    assert len(cache._cache) <= 3
    assert all([await cache.is_pending(uid) for uid in marked])


# ---- Re-review 2: cancelled fetches, empty key sets, lock waits, lookup swaps, clamping ------


async def test_cancelled_waiters_do_not_cancel_or_repeat_the_fetch() -> None:
    mock = MockJWKS(keys=[new_keypair()])
    jwks = _client_for(mock, min_refetch_interval=30.0)
    gate = asyncio.Event()
    real_fetch = jwks._fetch

    async def slow_fetch() -> dict[str, Any]:
        await gate.wait()
        return await real_fetch()

    jwks._fetch = slow_fetch  # type: ignore[method-assign]
    waiters = [asyncio.create_task(jwks.get_signing_key(f"bogus-{i}")) for i in range(20)]
    await asyncio.sleep(0)
    for w in waiters:  # e.g. clients disconnecting, or /ready's timeout firing
        w.cancel()
    await asyncio.gather(*waiters, return_exceptions=True)
    assert jwks._inflight is not None and not jwks._inflight.done()  # fetch still running
    gate.set()
    await jwks._inflight
    assert jwks.is_warm  # its result was recorded
    assert mock.fetches == 1  # and nobody started a second fetch


async def test_unexpected_fetch_errors_are_recorded_and_throttled() -> None:
    mock = MockJWKS(keys=[new_keypair()])
    jwks = _client_for(mock, min_refetch_interval=30.0)
    calls = 0

    async def broken_fetch() -> dict[str, Any]:
        nonlocal calls
        calls += 1
        raise RuntimeError("unexpected")

    jwks._fetch = broken_fetch  # type: ignore[method-assign]
    for _ in range(5):
        with pytest.raises(JWKSUnavailable):  # 503, never a raw 500
            await jwks.get_signing_key("any")
    assert calls == 1


@pytest.mark.parametrize(
    "document",
    [
        {"keys": []},
        {"keys": [{"kid": "x", "kty": "EC", "alg": "HS256"}]},
        {"keys": [{"kid": "x", "kty": ["EC"], "alg": ["ES256"]}]},
        {"keys": [{"kid": "x", "kty": "EC", "alg": "ES256", "crv": "P-256", "x": 123, "y": 1}]},
    ],
)
async def test_document_without_usable_keys_keeps_old_keys(document: dict[str, Any]) -> None:
    key = new_keypair()
    mock = MockJWKS(keys=[key])
    jwks = _client_for(mock, ttl=0.0, max_stale=60.0, min_refetch_interval=0.0)
    await jwks.refresh()

    async def bad_fetch() -> dict[str, Any]:
        return document

    jwks._fetch = bad_fetch  # type: ignore[method-assign]
    assert await jwks.get_signing_key(key.kid) is not None  # stale but still valid
    with pytest.raises(JWKSUnavailable):  # unknown kid can't be confirmed: 503, not 401
        await jwks.get_signing_key("someone-else")


async def test_stale_keys_are_served_while_another_request_refreshes() -> None:
    key = new_keypair()
    mock = MockJWKS(keys=[key])
    jwks = _client_for(mock, ttl=0.0, max_stale=60.0, min_refetch_interval=0.0)
    await jwks.refresh()
    gate = asyncio.Event()

    async def slow_fetch() -> dict[str, Any]:
        await gate.wait()
        return {"keys": []}

    jwks._fetch = slow_fetch  # type: ignore[method-assign]
    jwks._inflight = asyncio.create_task(jwks._fetch_and_store())  # a slow fetch in progress
    found = await asyncio.wait_for(jwks.get_signing_key(key.kid), timeout=1.0)
    assert found is not None
    gate.set()
    with pytest.raises(JWKSUnavailable):
        await jwks._inflight


def test_max_stale_is_never_below_ttl() -> None:
    jwks = JWKSClient(JWKS_URL, ttl=600.0, max_stale=300.0)
    assert jwks._max_stale == 600.0


async def test_set_lookup_discards_results_of_the_old_lookup() -> None:
    gate = asyncio.Event()

    async def old_lookup(_uid: uuid.UUID) -> bool:
        await gate.wait()
        return False

    async def real_lookup(_uid: uuid.UUID) -> bool:
        return True

    cache = PendingDeletionCache(lookup=old_lookup)
    user = uuid.uuid4()
    task = asyncio.create_task(cache.is_pending(user))
    await asyncio.sleep(0)
    cache.set_lookup(real_lookup)
    gate.set()
    assert await task is True
    assert await cache.is_pending(user) is True


async def test_pending_lookup_results_respect_the_bound() -> None:
    async def everyone(_uid: uuid.UUID) -> bool:
        return True

    cache = PendingDeletionCache(lookup=everyone)
    cache.MAX_ENTRIES = 3  # type: ignore[misc]
    for _ in range(10):
        assert await cache.is_pending(uuid.uuid4()) is True
    assert len(cache._cache) <= 3


# ---- Re-review 3: marks survive set_lookup; lookup answers expire -------------------------


async def test_set_lookup_keeps_explicit_marks() -> None:
    cache = PendingDeletionCache()
    user = uuid.uuid4()
    cache.mark_pending(user)

    async def not_yet_visible(_uid: uuid.UUID) -> bool:
        return False

    cache.set_lookup(not_yet_visible)
    assert await cache.is_pending(user) is True


async def test_lookup_answers_expire_after_ttl() -> None:
    calls = 0

    async def lookup(_uid: uuid.UUID) -> bool:
        nonlocal calls
        calls += 1
        return True

    cache = PendingDeletionCache(lookup=lookup, ttl=0.0)
    user = uuid.uuid4()
    await cache.is_pending(user)
    await cache.is_pending(user)
    assert calls == 2  # re-asked: lookup answers are not permanent entries


# ---- Re-review 4: shutdown, rotation race, lookup failures, eviction ----------------------


async def test_aclose_waits_for_the_fetch_and_allows_a_fresh_client() -> None:
    mock = MockJWKS(keys=[new_keypair()])
    jwks = JWKSClient(JWKS_URL, max_attempts=1)  # owns its client
    gate = asyncio.Event()

    async def hanging_fetch() -> dict[str, Any]:
        await gate.wait()
        return {"keys": []}

    jwks._fetch = hanging_fetch  # type: ignore[method-assign]
    waiter = asyncio.create_task(jwks.refresh())
    await asyncio.sleep(0)
    await jwks.aclose()
    assert jwks._client is None and jwks._inflight is None
    assert jwks._last_attempt_ok is False  # a cancelled fetch never counts as success
    waiter.cancel()
    await asyncio.gather(waiter, return_exceptions=True)
    del mock


async def test_kid_missing_from_a_fetch_older_than_the_request_is_503() -> None:
    old_key = new_keypair()
    mock = MockJWKS(keys=[old_key])
    jwks = _client_for(mock, min_refetch_interval=30.0)
    await jwks.refresh()  # fetch started BEFORE the next request
    rotated = new_keypair(kid="published-later")
    with pytest.raises(JWKSUnavailable):  # 503 (retry), not 401 (sign-out)
        await jwks.get_signing_key(rotated.kid)
    assert mock.fetches == 1  # still throttled


async def test_failing_deletion_lookup_is_503() -> None:
    from app.core.exceptions import ServiceUnavailable

    async def broken(_uid: uuid.UUID) -> bool:
        raise TimeoutError

    cache = PendingDeletionCache(lookup=broken)
    with pytest.raises(ServiceUnavailable):
        await cache.is_pending(uuid.uuid4())


async def test_full_cache_evicts_oldest_half_not_everything() -> None:
    async def nobody(_uid: uuid.UUID) -> bool:
        return False

    cache = PendingDeletionCache(lookup=nobody)
    cache.MAX_ENTRIES = 4  # type: ignore[misc]
    users = [uuid.uuid4() for _ in range(5)]
    for u in users:
        await cache.is_pending(u)
    assert users[0] not in cache._cache and users[1] not in cache._cache
    assert users[3] in cache._cache and users[4] in cache._cache
