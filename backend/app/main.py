"""MyNotes API — app factory (T027).

Run locally: `uv run uvicorn app.main:app --reload --port 8000`.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app.api.v1.router import api_router
from app.core.config import Settings, get_settings
from app.core.db import create_engine
from app.core.exceptions import register_exception_handlers
from app.core.logging import RequestContextMiddleware, configure_logging, get_logger
from app.core.security import PendingDeletionCache, TokenVerifier, install_http_security
from app.integrations.supabase.jwks import JWKSClient
from app.integrations.supabase.storage import StorageClient
from app.modules.profiles.router import make_deletion_lookup

API_DESCRIPTION = (
    "Private personal notes API (MVP). All endpoints except `/api/v1/health` and "
    "`/api/v1/ready` require a Supabase access token (`Authorization: Bearer <jwt>`). "
    'Errors use the envelope `{"error": {code, message, details, request_id}}`.'
)


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    settings.assert_safe_for_web()
    configure_logging(settings.log_level)
    log = get_logger("mynotes.app")

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        log.info("startup", environment=settings.environment)
        try:
            yield
        finally:
            await app.state.jwks.aclose()
            await app.state.engine.dispose()
            log.info("shutdown")

    app = FastAPI(
        title="MyNotes API",
        version="1.0.0",
        description=API_DESCRIPTION,
        lifespan=lifespan,
        docs_url="/api/v1/docs" if settings.environment != "production" else None,
        redoc_url=None,
        openapi_url="/openapi.json",
    )

    jwks = JWKSClient(settings.jwks_url, ttl=settings.jwks_cache_ttl, timeout=settings.jwks_timeout)
    app.state.settings = settings
    app.state.engine = create_engine(settings)
    app.state.jwks = jwks
    app.state.token_verifier = TokenVerifier(jwks, issuer=settings.jwt_issuer)
    # Users who requested account deletion get 401 ACCOUNT_DELETED (research R4, R11).
    app.state.pending_deletions = PendingDeletionCache(
        make_deletion_lookup(app.state.engine, settings)
    )
    publishable_key = settings.supabase_publishable_key.get_secret_value()
    # Storage calls act as the signed-in user (publishable key + their token), so the bucket
    # policies apply (US5). Tests replace this factory.
    app.state.storage_for_user = lambda access_token: StorageClient.for_user(
        settings.supabase_base_url, publishable_key, access_token
    )

    register_exception_handlers(app)
    install_http_security(app, settings)
    # Outermost: request id + access log wraps everything, including CORS and errors.
    app.add_middleware(RequestContextMiddleware)

    app.include_router(api_router)
    return app


_app: FastAPI | None = None


def __getattr__(name: str) -> FastAPI:
    """`app.main:app` is built lazily so importing this module never requires configuration."""
    global _app
    if name == "app":
        if _app is None:
            _app = create_app()
        return _app
    raise AttributeError(name)
