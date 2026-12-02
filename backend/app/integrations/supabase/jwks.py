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
import contextlib
import contextvars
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
        max_stale: float | None = None,
        timeout: float = 3.0,
        max_attempts: int = 3,
        min_refetch_interval: float = 30.0,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self._url = url
        self._ttl = ttl
        # Cached keys are trusted past the TTL only while refreshes fail, and never longer
        # than this (revoked keys must not stay valid through a long outage).
        self._max_stale = max(ttl, max_stale if max_stale is not None else 6 * ttl)
        self._timeout = timeout
        self._max_attempts = max_attempts
        self._min_refetch_interval = min_refetch_interval
        self._client = http_client
        self._owns_client = http_client is None
        self._keys: dict[str, jwt.PyJWK] = {}
        self._fetched_at: float | None = None  # last SUCCESSFUL fetch
        self._attempted_at: float | None = None  # end of the last attempt, success or not
        self._started_at: float | None = None  # start of the last (or current) fetch
        self._last_attempt_ok = False
        # The ONE fetch in progress. Callers wait on it through asyncio.shield: a cancelled
        # caller (client disconnect, /ready timeout) never cancels or discards the fetch.
        self._inflight: asyncio.Task[None] | None = None

    async def aclose(self) -> None:
        task, self._inflight = self._inflight, None
        if task is not None and not task.done():
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError, JWKSUnavailable):
                await task  # don't close the HTTP client under a running fetch
        if self._client is not None and self._owns_client:
            await self._client.aclose()
            self._client = None  # a later lifespan creates a fresh client

    def _age(self) -> float | None:
        return None if self._fetched_at is None else time.monotonic() - self._fetched_at

    def _fresh(self) -> bool:
        age = self._age()
        return age is not None and age < self._ttl

    def _usable(self) -> bool:
        """Keys exist and are not older than `max_stale` (stale-while-error bound)."""
        age = self._age()
        return bool(self._keys) and age is not None and age < self._max_stale

    @property
    def is_warm(self) -> bool:
        return self._usable()

    def _recently_attempted(self) -> bool:
        return (
            self._attempted_at is not None
            and (time.monotonic() - self._attempted_at) < self._min_refetch_interval
        )

    async def get_signing_key(self, kid: str) -> jwt.PyJWK | None:
        """Return the key for `kid`; None only when a SUCCESSFUL fetch confirms it is unknown.

        Raises `JWKSUnavailable` when the key set cannot be confirmed (fetch failing and no
        usable cache, or an unknown `kid` that could not be checked), so callers answer 503
        (an outage) rather than 401 (a bad token).
        """
        requested_at = time.perf_counter()  # high resolution (monotonic is ~15 ms on Windows)
        if not self._fresh():
            await self.refresh()  # serves usable stale keys if the fetch fails
        key = self._keys.get(kid)
        if key is not None:
            return key
        await self._refetch_for_unknown_kid(kid)
        key = self._keys.get(kid)
        if key is None and self._started_at is not None and self._started_at < requested_at:
            # Only a fetch that STARTED after this request can prove the kid unknown: an
            # older one may predate a key rotation. Retryable 503, not a sign-out 401.
            raise JWKSUnavailable("kid not confirmed by a fetch newer than the request")
        return key

    def _fetching(self) -> bool:
        return self._inflight is not None and not self._inflight.done()

    async def _join_fetch(self) -> None:
        """Start the shared fetch if none is running, then wait for its outcome."""
        task = self._inflight
        if task is None or task.done():
            # Fresh context: the shared fetch must not log under the starting request's id.
            task = asyncio.create_task(self._fetch_and_store(), context=contextvars.Context())
            # Mark the exception as retrieved even if every waiter was cancelled.
            task.add_done_callback(lambda t: t.cancelled() or t.exception())
            self._inflight = task
        await asyncio.shield(task)

    async def refresh(self) -> None:
        """Make sure the cache is fresh; on failure keep usable stale keys or raise."""
        if self._fresh():
            return
        if self._fetching():
            if self._usable():
                return  # serve stale keys while another request refreshes
        elif self._recently_attempted() and not self._last_attempt_ok:
            # A fetch just failed: don't hammer the auth server (also on a cold start).
            if self._usable():
                return
            raise JWKSUnavailable("JWKS fetch recently failed")
        try:
            await self._join_fetch()
        except JWKSUnavailable:
            if self._usable():
                log.warning("jwks_serving_stale_keys")
                return
            raise

    async def _refetch_for_unknown_kid(self, kid: str) -> None:
        if not self._fetching():
            if kid in self._keys:
                return
            if self._recently_attempted():
                if self._last_attempt_ok:
                    return  # confirmed recently: the kid really is unknown
                raise JWKSUnavailable("cannot confirm unknown kid: JWKS fetch recently failed")
        # Concurrent requests all join the same single fetch.
        await self._join_fetch()

    async def _fetch_and_store(self) -> None:
        """Runs as the shared background task; every outcome is recorded.

        A document without any usable key counts as a failed fetch and the previous keys are
        kept until `max_stale` (accepted tradeoff: an outage that serves an empty or broken
        key set must not sign everyone out; revocation still takes effect within max_stale).
        """
        self._started_at = time.perf_counter()
        try:
            data = await self._fetch()
            keys = self._parse(data)
            if not keys:
                raise JWKSUnavailable("JWKS document has no usable keys")
        except BaseException as exc:  # incl. cancellation at shutdown: never leave "ok" behind
            self._last_attempt_ok = False
            self._attempted_at = time.monotonic()  # throttle measured from the END of a failure
            if isinstance(exc, JWKSUnavailable) or not isinstance(exc, Exception):
                raise  # JWKSUnavailable as is; CancelledError & co. must propagate
            raise JWKSUnavailable("JWKS fetch failed") from exc
        self._keys = keys
        self._fetched_at = self._attempted_at = time.monotonic()
        self._last_attempt_ok = True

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
            kty = jwk.get("kty")
            if not isinstance(kid, str) or not isinstance(alg, str) or not isinstance(kty, str):
                continue
            if alg not in ALLOWED_KEY_ALGORITHMS or kty not in {"EC", "RSA"} or "d" in jwk:
                continue
            try:
                keys[kid] = jwt.PyJWK(jwk)
            except (jwt.PyJWTError, TypeError, ValueError, KeyError):
                log.warning("jwks_key_skipped", kid=kid)
        return keys
