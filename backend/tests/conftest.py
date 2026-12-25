"""Shared test fixtures: settings, an ES256 key pair, a token factory and a mock JWKS server."""

from __future__ import annotations

import time
import uuid
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from typing import Any

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import FastAPI

from app.core.config import Settings
from app.core.security import TokenVerifier
from app.integrations.supabase.jwks import JWKSClient

SUPABASE_URL = "http://supabase.test"
ISSUER = f"{SUPABASE_URL}/auth/v1"
JWKS_URL = f"{ISSUER}/.well-known/jwks.json"
KID = "test-key-1"
USER_ID = uuid.UUID("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")


def make_settings(**overrides: Any) -> Settings:
    values: dict[str, Any] = {
        "environment": "test",
        "database_url": "postgresql+asyncpg://mynotes_api:x@127.0.0.1:1/postgres",
        "supabase_url": SUPABASE_URL,
        "supabase_publishable_key": "test-publishable-key",
        "cors_origins": "http://localhost:3000",
        "db_connect_timeout": 0.5,
    }
    values.update(overrides)
    return Settings(_env_file=None, **values)  # type: ignore[call-arg]


@dataclass
class KeyPair:
    kid: str
    private_key: ec.EllipticCurvePrivateKey

    @property
    def public_jwk(self) -> dict[str, Any]:
        jwk: dict[str, Any] = jwt.algorithms.ECAlgorithm.to_jwk(
            self.private_key.public_key(), as_dict=True
        )
        jwk.update({"kid": self.kid, "alg": "ES256", "use": "sig"})
        return jwk


def new_keypair(kid: str = KID) -> KeyPair:
    return KeyPair(kid=kid, private_key=ec.generate_private_key(ec.SECP256R1()))


@dataclass
class MockJWKS:
    """A fake `/.well-known/jwks.json` endpoint that counts fetches."""

    keys: list[KeyPair]
    fetches: int = 0
    fail: bool = False
    extra: list[dict[str, Any]] = field(default_factory=list)

    def handler(self, request: httpx.Request) -> httpx.Response:
        assert str(request.url) == JWKS_URL
        self.fetches += 1
        if self.fail:
            raise httpx.ConnectError("unreachable", request=request)
        return httpx.Response(200, json={"keys": [k.public_jwk for k in self.keys] + self.extra})

    def client(self) -> JWKSClient:
        transport = httpx.MockTransport(self.handler)
        return JWKSClient(
            JWKS_URL,
            http_client=httpx.AsyncClient(transport=transport),
            min_refetch_interval=0.0,
            max_attempts=1,
        )


TokenFactory = Callable[..., str]


@pytest.fixture
def keypair() -> KeyPair:
    return new_keypair()


@pytest.fixture
def mock_jwks(keypair: KeyPair) -> MockJWKS:
    return MockJWKS(keys=[keypair])


@pytest.fixture
def make_token(keypair: KeyPair) -> TokenFactory:
    def _make(
        *,
        key: KeyPair | None = None,
        kid: str | None = None,
        drop: tuple[str, ...] = (),
        headers: dict[str, Any] | None = None,
        **claim_overrides: Any,
    ) -> str:
        signer = key or keypair
        now = int(time.time())
        claims: dict[str, Any] = {
            "iss": ISSUER,
            "aud": "authenticated",
            "sub": str(USER_ID),
            "role": "authenticated",
            "email": "a@test.local",
            "iat": now,
            "exp": now + 3600,
        }
        claims.update(claim_overrides)
        for name in drop:
            claims.pop(name, None)
        hdrs = {"kid": kid if kid is not None else signer.kid}
        hdrs.update(headers or {})
        return jwt.encode(claims, signer.private_key, algorithm="ES256", headers=hdrs)

    return _make


async def _nobody_pending(_user_id: uuid.UUID) -> bool:
    return False


def install_jwks(app: FastAPI, jwks: JWKSClient) -> None:
    """Unit-test app setup: the mock JWKS, and a pending-deletion lookup that needs no database
    (the real one would fail, answering 503 before any route runs; US6 review). A test that
    needs a pending user sets its own lookup."""
    app.state.jwks = jwks
    app.state.token_verifier = TokenVerifier(jwks, issuer=ISSUER)
    app.state.pending_deletions.set_lookup(_nobody_pending)


@pytest.fixture
def settings() -> Iterator[Settings]:
    yield make_settings()
