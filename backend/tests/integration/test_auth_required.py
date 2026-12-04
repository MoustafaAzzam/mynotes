"""T045 — every private route refuses anonymous callers (FR-AUTH-08, Art. III.1).

Parametrized from `contracts/openapi.yaml`, so each route added in a later story is covered
automatically. A contract route the app does not implement yet is skipped (not passed), and the
skip reason names it.
"""

from __future__ import annotations

import uuid
from pathlib import Path
from typing import Any

import httpx
import pytest
import yaml
from fastapi import FastAPI

pytestmark = pytest.mark.integration

CONTRACT = Path(__file__).resolve().parents[3] / "specs/001-mynotes-mvp/contracts/openapi.yaml"
PUBLIC_PATHS = {"/api/v1/health", "/api/v1/ready"}
HTTP_METHODS = {"get", "post", "put", "patch", "delete"}


def _contract_operations() -> list[tuple[str, str]]:
    spec: dict[str, Any] = yaml.safe_load(CONTRACT.read_text(encoding="utf-8"))
    return [
        (method.upper(), path)
        for path, item in spec["paths"].items()
        if path not in PUBLIC_PATHS
        for method in item
        if method in HTTP_METHODS
    ]


OPERATIONS = _contract_operations()


def _implemented(app: FastAPI) -> set[tuple[str, str]]:
    # Read from the app's own OpenAPI document: since FastAPI 0.165 included routers are kept
    # as lazy `_IncludedRouter` objects, so `app.routes` holds no `APIRoute` for them (an
    # earlier version of this check therefore skipped every route).
    return {
        (method.upper(), path)
        for path, item in app.openapi()["paths"].items()
        for method in item
        if method in HTTP_METHODS
    }


def test_route_discovery_sees_the_api_routes(api_app: FastAPI) -> None:
    assert ("GET", "/api/v1/health") in _implemented(api_app)


def _concrete(path: str) -> str:
    """Fill every `{param}` with a random UUID (all MyNotes path params are UUIDs)."""
    parts = [str(uuid.uuid4()) if p.startswith("{") else p for p in path.split("/")]
    return "/".join(parts)


def test_contract_lists_the_private_routes() -> None:
    assert len(OPERATIONS) >= 9, OPERATIONS  # sanity: the contract was parsed


@pytest.mark.parametrize(("method", "path"), OPERATIONS, ids=[f"{m} {p}" for m, p in OPERATIONS])
@pytest.mark.parametrize(
    "authorization",
    [None, "Bearer not-a-jwt", "Basic dXNlcjpwYXNz"],
    ids=["no-token", "garbage-token", "wrong-scheme"],
)
async def test_private_route_requires_auth(
    api_app: FastAPI,
    api: httpx.AsyncClient,
    method: str,
    path: str,
    authorization: str | None,
) -> None:
    if (method, path) not in _implemented(api_app):
        pytest.skip(f"{method} {path} is not implemented yet (later user story)")
    headers = {"Authorization": authorization} if authorization else {}
    # No body: authentication must be decided before any body validation.
    resp = await api.request(method, _concrete(path), headers=headers)
    assert resp.status_code == 401, resp.text
    assert resp.json()["error"]["code"] == "UNAUTHORIZED"
    assert resp.headers.get("www-authenticate", "").lower().startswith("bearer")


def test_no_undocumented_api_routes(api_app: FastAPI) -> None:
    """Every implemented /api route is in the contract, so the test above covers it."""
    documented = {(m, p) for m, p in OPERATIONS} | {("GET", p) for p in PUBLIC_PATHS}
    undocumented = sorted(
        f"{m} {p}"
        for m, p in _implemented(api_app)
        if p.startswith("/api/") and (m, p) not in documented
    )
    assert undocumented == []
