"""T030 — liveness and readiness against the local stack (research R19)."""

from __future__ import annotations

from collections.abc import AsyncIterator

import httpx
import pytest

from app.main import create_app
from tests.integration.conftest import _local_settings

pytestmark = pytest.mark.integration


async def test_health_is_200(api: httpx.AsyncClient) -> None:
    resp = await api.get("/api/v1/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}


async def test_ready_is_200_with_local_stack(api: httpx.AsyncClient) -> None:
    resp = await api.get("/api/v1/ready")
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"status": "ready", "checks": {"database": "ok", "jwks": "ok"}}


@pytest.fixture
async def api_without_db() -> AsyncIterator[httpx.AsyncClient]:
    settings = _local_settings(
        database_url="postgresql+asyncpg://mynotes_api:x@127.0.0.1:1/postgres",
        db_connect_timeout=0.5,
    )
    app = create_app(settings)
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://api.test") as client:
        yield client
    await app.state.jwks.aclose()
    await app.state.engine.dispose()


async def test_ready_is_503_when_db_unreachable(api_without_db: httpx.AsyncClient) -> None:
    resp = await api_without_db.get("/api/v1/ready")
    assert resp.status_code == 503
    body = resp.json()
    assert body["error"]["code"] == "SERVICE_UNAVAILABLE"
    # Reveals nothing about hosts, ports or versions.
    assert "127.0.0.1" not in resp.text and "postgres" not in resp.text.lower()
    assert resp.headers["retry-after"] == "5"


async def test_health_stays_200_when_db_unreachable(api_without_db: httpx.AsyncClient) -> None:
    resp = await api_without_db.get("/api/v1/health")
    assert resp.status_code == 200
