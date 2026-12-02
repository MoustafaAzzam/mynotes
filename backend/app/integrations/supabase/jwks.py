"""Cached JWKS client for Supabase's asymmetric signing keys (T023; research R4 / ADR-0002, R19).

* Keys are cached for `ttl` seconds (default 10 minutes).
* An unknown `kid` forces ONE refetch (key rotation), rate-limited so that a flood of tokens
  with random `kid`s cannot hammer the auth server.
* Fetches time out after 3 s and are retried at most 3 times with exponential backoff and
  jitter (idempotent GET).

Async (httpx) rather than PyJWT's blocking `PyJWKClient`, so verification never blocks the event
loop; PyJWT still parses the keys (`PyJWKSet`).
"""

from __future__ import annotations

import asyncio
import random
import time
from typing import Any

import httpx
import jwt

from app.core.logging import get_logger

log = get_logger("mynotes.jwks")

ALLOWED_KEY_ALGORITHMS = frozenset({"ES256", "RS256"})


class JWKSUnavailable(Exception):
    """The key set could not be fetched (network error, timeout, bad response)."""


class JWKSClient:
    def __init__(
        self,
        url: str,
        *,
        ttl: float = 600.0,
        timeout: float = 3.0,
        max_attempts: int = 3,
        min_refetch_interval: float = 30.0,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self._url = url
        self._ttl = ttl
        self._timeout = timeout
        self._max_attempts = max_attempts
        self._min_refetch_interval = min_refetch_interval
        self._client = http_client
        self._owns_client = http_client is None
        self._keys: dict[str, jwt.PyJWK] = {}
        self._fetched_at: float | None = None
        self._lock = asyncio.Lock()

    async def aclose(self) -> None:
        if self._client is not None and self._owns_client:
            await self._client.aclose()

    @property
    def is_warm(self) -> bool:
        return self._fetched_at is not None and bool(self._keys)

    def _fresh(self) -> bool:
        return self._fetched_at is not None and (time.monotonic() - self._fetched_at) < self._ttl

    async def get_signing_key(self, kid: str) -> jwt.PyJWK | None:
        """Return the key for `kid`, or None if it is unknown even after one refetch."""
        if not self._fresh():
            await self.refresh()
        key = self._keys.get(kid)
        if key is not None:
            return key
        # Unknown kid: maybe the keys rotated. Refetch once, unless we just did.
        if self._fetched_at is None or (time.monotonic() - self._fetched_at) >= (
            self._min_refetch_interval
        ):
            await self.refresh(force=True)
        return self._keys.get(kid)

    async def refresh(self, *, force: bool = False) -> None:
        async with self._lock:
            if not force and self._fresh():
                return
            data = await self._fetch()
            self._keys = self._parse(data)
            self._fetched_at = time.monotonic()

    async def _fetch(self) -> dict[str, Any]:
        if self._client is None:
            self._client = httpx.AsyncClient(timeout=self._timeout)
        last_exc: Exception | None = None
        for attempt in range(self._max_attempts):
            try:
                resp = await self._client.get(self._url, timeout=self._timeout)
                resp.raise_for_status()
                data = resp.json()
                if not isinstance(data, dict) or not isinstance(data.get("keys"), list):
                    raise JWKSUnavailable("malformed JWKS document")
                return data
            except (httpx.HTTPError, ValueError, JWKSUnavailable) as exc:
                last_exc = exc
                log.warning("jwks_fetch_failed", attempt=attempt + 1, exc_type=type(exc).__name__)
                if attempt + 1 < self._max_attempts:
                    await asyncio.sleep(min(2.0, 0.1 * (2**attempt)) + random.uniform(0, 0.1))  # noqa: S311
        raise JWKSUnavailable("JWKS fetch failed") from last_exc

    @staticmethod
    def _parse(data: dict[str, Any]) -> dict[str, jwt.PyJWK]:
        keys: dict[str, jwt.PyJWK] = {}
        for jwk in data["keys"]:
            if not isinstance(jwk, dict):
                continue
            kid = jwk.get("kid")
            alg = jwk.get("alg")
            # Only asymmetric public keys with an explicit, allowed algorithm are accepted.
            if not isinstance(kid, str) or alg not in ALLOWED_KEY_ALGORITHMS:
                continue
            if jwk.get("kty") not in {"EC", "RSA"} or "d" in jwk:
                continue
            try:
                keys[kid] = jwt.PyJWK(jwk)
            except jwt.PyJWTError:
                log.warning("jwks_key_skipped", kid=kid)
        return keys
