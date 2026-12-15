"""Fixtures for integration tests against the LOCAL Supabase stack (`supabase start`).

Connection settings come from `backend/.env` (filled from `supabase status`, quickstart §2).
Access tokens are minted with the local, gitignored ES256 signing key
(`supabase/signing_keys.json`), so they are verified exactly like real Supabase tokens, through
the local auth server's JWKS endpoint.

Never point these tests at a hosted project with real users (Art. VII.6).
"""

from __future__ import annotations

import json
import time
import uuid
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

import httpx
import jwt
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.config import Settings
from app.core.db import create_engine, user_transaction
from app.core.security import limiter
from app.main import create_app

pytestmark = pytest.mark.integration

REPO_ROOT = Path(__file__).resolve().parents[3]
SIGNING_KEYS = REPO_ROOT / "supabase" / "signing_keys.json"

# Synthetic users from supabase/seed.sql.
USER_A = uuid.UUID("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
USER_B = uuid.UUID("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb")


def _local_settings(**overrides: Any) -> Settings:
    settings = Settings(environment="test", **overrides)  # backend/.env + environment
    host = settings.supabase_url.host or ""
    if host not in {"127.0.0.1", "localhost"}:
        pytest.fail("integration tests must run against the local Supabase stack only")
    return settings


@pytest.fixture(scope="session")
def local_settings() -> Settings:
    return _local_settings()


@pytest.fixture(scope="session")
def signing_key() -> dict[str, Any]:
    if not SIGNING_KEYS.exists():
        pytest.fail("supabase/signing_keys.json missing — run `pnpm supabase:keygen`")
    keys = json.loads(SIGNING_KEYS.read_text(encoding="utf-8"))
    key: dict[str, Any] = keys[0]
    return key


MintToken = Callable[..., str]


@pytest.fixture(scope="session")
def mint_token(local_settings: Settings, signing_key: dict[str, Any]) -> MintToken:
    private = jwt.PyJWK(signing_key)

    def _mint(user_id: uuid.UUID, **overrides: Any) -> str:
        now = int(time.time())
        claims: dict[str, Any] = {
            "iss": local_settings.jwt_issuer,
            "aud": "authenticated",
            "sub": str(user_id),
            "role": "authenticated",
            "email": f"{str(user_id)[0]}@test.local",
            "iat": now,
            "exp": now + 600,
            "session_id": str(uuid.uuid4()),
        }
        claims.update(overrides)
        return jwt.encode(
            claims, private.key, algorithm="ES256", headers={"kid": signing_key["kid"]}
        )

    return _mint


def claims_for(user_id: uuid.UUID) -> dict[str, Any]:
    return {"sub": str(user_id), "role": "authenticated", "aud": "authenticated"}


@pytest.fixture
async def engine(local_settings: Settings) -> AsyncIterator[AsyncEngine]:
    eng = create_engine(local_settings, pool_size=2)
    yield eng
    await eng.dispose()


@pytest.fixture
async def api_app(local_settings: Settings) -> AsyncIterator[FastAPI]:
    app = create_app(local_settings)
    yield app
    await app.state.jwks.aclose()
    await app.state.engine.dispose()


@pytest.fixture
async def api(api_app: FastAPI) -> AsyncIterator[httpx.AsyncClient]:
    transport = httpx.ASGITransport(app=api_app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://api.test") as client:
        yield client


# ------------------------------------------------------------------------------------------
# Notes helpers (US2)
# ------------------------------------------------------------------------------------------

AuthHeaders = Callable[[uuid.UUID], dict[str, str]]


@pytest.fixture
def auth_headers(mint_token: MintToken) -> AuthHeaders:
    def _headers(user_id: uuid.UUID) -> dict[str, str]:
        return {"Authorization": f"Bearer {mint_token(user_id)}"}

    return _headers


async def _delete_all_notes(settings: Settings) -> None:
    eng = create_engine(settings, pool_size=1)
    try:
        for user_id in (USER_A, USER_B):
            async with user_transaction(eng, claims_for(user_id)) as conn:
                await conn.execute(text("delete from app.notes"))
                await conn.execute(text("delete from app.tags"))
    finally:
        await eng.dispose()


@pytest.fixture
async def clean_notes(local_settings: Settings) -> AsyncIterator[None]:
    """Start and end with no notes for the seeded users A and B."""
    await _delete_all_notes(local_settings)
    yield
    await _delete_all_notes(local_settings)


@pytest.fixture(autouse=True)
def _fresh_rate_limits() -> None:
    # The limiter is process-global (in-memory); each test starts with a full allowance.
    limiter.enabled = True
    limiter.reset()


def paragraph_doc(*paragraphs: str) -> dict[str, Any]:
    return {
        "type": "doc",
        "content": [
            {"type": "paragraph", "content": [{"type": "text", "text": p}]}
            if p
            else {"type": "paragraph"}
            for p in paragraphs
        ],
    }


def save_body(title: str = "Title", *paragraphs: str, **overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "title": title,
        "content": paragraph_doc(*(paragraphs or ("Body",))),
        "is_pinned": False,
        "color": None,
        "tag_ids": [],
        "attachment_ids": [],
    }
    body.update(overrides)
    return body
