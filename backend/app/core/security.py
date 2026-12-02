"""Authentication and HTTP hardening.

T024 — access-token verification and the `CurrentUser` dependency (research R4 / ADR-0002):
  signature via JWKS, `alg` allow-list (ES256/RS256 only), `iss`, `aud=authenticated`, `exp`
  with 30 s leeway, `nbf`/`iat`, required `sub` (UUID) and `role=authenticated`. The user id is
  the `sub` claim only. Users with a pending account deletion get `401 ACCOUNT_DELETED`
  (60 s in-process cache).

T025 — CORS allowlist, security headers, JSON body cap and rate limiting (research R14, R15).
"""

from __future__ import annotations

import time
import uuid
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from types import MappingProxyType
from typing import Annotated, Any

import jwt
from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from slowapi import Limiter
from slowapi.errors import RateLimitExceeded
from starlette.responses import Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.config import Settings
from app.core.exceptions import (
    AccountDeleted,
    PayloadTooLarge,
    RateLimited,
    ServiceUnavailable,
    Unauthorized,
    error_response,
)
from app.core.logging import get_logger
from app.integrations.supabase.jwks import JWKSClient, JWKSUnavailable

log = get_logger("mynotes.security")

ALLOWED_ALGORITHMS = ("ES256", "RS256")
AUDIENCE = "authenticated"
LEEWAY_SECONDS = 30
_REQUIRED_CLAIMS = ("exp", "iat", "iss", "aud", "sub", "role")


# ------------------------------------------------------------------------------------------
# Current user
# ------------------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class CurrentUser:
    """The verified caller. Immutable; built only from verified token claims."""

    id: uuid.UUID
    email: str | None
    claims: Mapping[str, Any] = field(repr=False)


DeletionLookup = Callable[[uuid.UUID], Awaitable[bool]]


async def _no_pending_deletions(_user_id: uuid.UUID) -> bool:
    return False


class PendingDeletionCache:
    """Answers "has this user requested account deletion?" with a 60 s cache (research R4).

    The lookup is supplied by the profiles module once `app.account_deletion_requests` exists
    (US6); until then nobody is pending.
    """

    def __init__(self, lookup: DeletionLookup = _no_pending_deletions, ttl: float = 60.0) -> None:
        self._lookup = lookup
        self._ttl = ttl
        self._cache: dict[uuid.UUID, tuple[bool, float]] = {}

    def set_lookup(self, lookup: DeletionLookup) -> None:
        self._lookup = lookup
        self._cache.clear()

    def mark_pending(self, user_id: uuid.UUID) -> None:
        """Called right after a deletion request so the user is locked out immediately."""
        self._cache[user_id] = (True, time.monotonic())

    async def is_pending(self, user_id: uuid.UUID) -> bool:
        hit = self._cache.get(user_id)
        now = time.monotonic()
        if hit is not None and (hit[0] or now - hit[1] < self._ttl):
            return hit[0]
        pending = await self._lookup(user_id)
        if len(self._cache) > 10_000:
            self._cache.clear()
        self._cache[user_id] = (pending, now)
        return pending


class TokenVerifier:
    def __init__(self, jwks: JWKSClient, *, issuer: str) -> None:
        self._jwks = jwks
        self._issuer = issuer

    async def verify(self, token: str) -> CurrentUser:
        """Verify a Supabase access token. Every failure raises `Unauthorized` (no details)."""
        try:
            header = jwt.get_unverified_header(token)
        except jwt.PyJWTError as exc:
            raise Unauthorized() from exc

        alg = header.get("alg")
        kid = header.get("kid")
        if alg not in ALLOWED_ALGORITHMS or not isinstance(kid, str) or not kid:
            raise Unauthorized()

        try:
            key = await self._jwks.get_signing_key(kid)
        except JWKSUnavailable as exc:
            # We cannot verify right now; this is an outage, not a bad token.
            raise ServiceUnavailable() from exc
        if key is None or key.algorithm_name != alg:
            raise Unauthorized()

        try:
            claims: dict[str, Any] = jwt.decode(
                token,
                key=key.key,
                algorithms=[alg],
                audience=AUDIENCE,
                issuer=self._issuer,
                leeway=LEEWAY_SECONDS,
                options={"require": list(_REQUIRED_CLAIMS), "verify_signature": True},
            )
        except jwt.PyJWTError as exc:
            raise Unauthorized() from exc

        if claims.get("role") != "authenticated":
            raise Unauthorized()
        try:
            user_id = uuid.UUID(str(claims["sub"]))
        except (KeyError, ValueError) as exc:
            raise Unauthorized() from exc

        email = claims.get("email")
        return CurrentUser(
            id=user_id,
            email=email if isinstance(email, str) else None,
            claims=MappingProxyType(dict(claims)),
        )


_bearer = HTTPBearer(auto_error=False)


async def get_current_user(
    request: Request,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
) -> CurrentUser:
    """FastAPI dependency: the verified caller, or 401."""
    if credentials is None or credentials.scheme.lower() != "bearer" or not credentials.credentials:
        raise Unauthorized()
    verifier: TokenVerifier = request.app.state.token_verifier
    user = await verifier.verify(credentials.credentials)
    deletions: PendingDeletionCache = request.app.state.pending_deletions
    if await deletions.is_pending(user.id):
        raise AccountDeleted()
    request.state.user_id = str(user.id)  # rate-limit key
    return user


CurrentUserDep = Annotated[CurrentUser, Depends(get_current_user)]


# ------------------------------------------------------------------------------------------
# Rate limiting (research R15). In-memory storage suits the single Render instance.
# ------------------------------------------------------------------------------------------

LIMIT_UPLOADS = "30/minute"
LIMIT_WRITES = "120/minute"
LIMIT_ACCOUNT_DELETION = "3/hour"
LIMIT_READS = "600/minute"


def rate_limit_key(request: Request) -> str:
    user_id = getattr(request.state, "user_id", None)
    if user_id:
        return f"user:{user_id}"
    client = request.client
    return f"ip:{client.host if client else 'unknown'}"


limiter = Limiter(key_func=rate_limit_key, headers_enabled=False, storage_uri="memory://")


def _rate_limit_handler(_request: Request, exc: Exception) -> Response:
    if not isinstance(exc, RateLimitExceeded):
        raise exc
    retry_after = 60
    limit = getattr(exc, "limit", None)
    if limit is not None:
        try:
            retry_after = int(limit.limit.get_expiry())
        except (AttributeError, TypeError, ValueError):
            retry_after = 60
    err = RateLimited(retry_after)
    return error_response(err.status_code, err.code, err.message, err.details, err.headers)


# ------------------------------------------------------------------------------------------
# Security headers and body size cap (pure ASGI, so streaming responses are unaffected).
# ------------------------------------------------------------------------------------------

_SECURITY_HEADERS: tuple[tuple[bytes, bytes], ...] = (
    (b"strict-transport-security", b"max-age=63072000; includeSubDomains"),
    (b"x-content-type-options", b"nosniff"),
    (b"referrer-policy", b"no-referrer"),
    (b"x-frame-options", b"DENY"),
    (b"cross-origin-resource-policy", b"same-site"),
)


class SecurityHeadersMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        is_api = str(scope.get("path", "")).startswith("/api/v1/")

        async def send_wrapper(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                headers.extend(_SECURITY_HEADERS)
                if is_api:
                    headers.append((b"cache-control", b"no-store"))
                message["headers"] = headers
            await send(message)

        await self.app(scope, receive, send_wrapper)


class BodySizeLimitMiddleware:
    """Rejects non-multipart request bodies above `max_bytes` with 413 PAYLOAD_TOO_LARGE.

    Multipart uploads are capped by their own routes (attachments, avatar), which stream and
    count bytes against their specific limits.
    """

    def __init__(self, app: ASGIApp, max_bytes: int) -> None:
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = {k.lower(): v for k, v in scope.get("headers", [])}
        if headers.get(b"content-type", b"").lower().startswith(b"multipart/form-data"):
            await self.app(scope, receive, send)
            return

        too_large = PayloadTooLarge()
        declared = headers.get(b"content-length")
        if declared is not None:
            try:
                if int(declared) > self.max_bytes:
                    resp = error_response(413, too_large.code, too_large.message)
                    await resp(scope, receive, send)
                    return
            except ValueError:
                pass

        received = 0

        async def limited_receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self.max_bytes:
                    raise PayloadTooLarge()
            return message

        await self.app(scope, limited_receive, send)


def install_http_security(app: FastAPI, settings: Settings) -> None:
    """Add CORS, security headers, body cap and the rate limiter to the app."""
    app.state.limiter = limiter
    app.add_exception_handler(RateLimitExceeded, _rate_limit_handler)
    app.add_middleware(BodySizeLimitMiddleware, max_bytes=settings.json_body_max_bytes)
    app.add_middleware(SecurityHeadersMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=False,  # bearer tokens, no cookies
        allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE"],
        allow_headers=["Authorization", "Content-Type", "If-Match", "X-Request-ID"],
        expose_headers=["ETag", "Location", "X-Request-ID", "Retry-After"],
        max_age=600,
    )
