"""`/api/v1` router: health, readiness and (later) the module routers (T026; research R19)."""

from __future__ import annotations

import asyncio
from typing import Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.exceptions import ServiceUnavailable
from app.core.logging import get_logger
from app.integrations.supabase.jwks import JWKSClient
from app.modules.attachments.router import router as attachments_router
from app.modules.notes.router import router as notes_router
from app.modules.profiles.router import router as profiles_router
from app.modules.tags.router import router as tags_router

log = get_logger("mynotes.health")

DB_READY_TIMEOUT_S = 2.0
JWKS_READY_TIMEOUT_S = 3.5

api_router = APIRouter(prefix="/api/v1")


class HealthResponse(BaseModel):
    status: Literal["ok"]


class ReadyResponse(BaseModel):
    status: Literal["ready"]
    checks: dict[str, Literal["ok", "fail"]]


@api_router.get(
    "/health",
    tags=["health"],
    operation_id="getHealth",
    summary="Liveness — process is up (no dependency checks, no secrets)",
    response_model=HealthResponse,
)
async def get_health() -> HealthResponse:
    return HealthResponse(status="ok")


async def _check_db(engine: AsyncEngine) -> bool:
    try:
        async with asyncio.timeout(DB_READY_TIMEOUT_S), engine.connect() as conn:
            await conn.execute(text("select 1"))
        return True
    except Exception as exc:  # any failure means "not ready"
        log.warning("ready_db_failed", exc_type=type(exc).__name__)
        return False


async def _check_jwks(jwks: JWKSClient) -> bool:
    if jwks.is_warm:
        return True
    try:
        async with asyncio.timeout(JWKS_READY_TIMEOUT_S):
            await jwks.refresh()
        return jwks.is_warm
    except Exception as exc:
        log.warning("ready_jwks_failed", exc_type=type(exc).__name__)
        return False


@api_router.get(
    "/ready",
    tags=["health"],
    operation_id="getReadiness",
    summary="Readiness — database and JWKS reachable within timeouts (reveals no secrets)",
    response_model=ReadyResponse,
    responses={503: {"description": "Not ready"}},
)
async def get_readiness(request: Request) -> ReadyResponse:
    db_ok, jwks_ok = await asyncio.gather(
        _check_db(request.app.state.engine), _check_jwks(request.app.state.jwks)
    )
    if not (db_ok and jwks_ok):
        raise ServiceUnavailable(retry_after_seconds=5)
    return ReadyResponse(status="ready", checks={"database": "ok", "jwks": "ok"})


api_router.include_router(notes_router)
api_router.include_router(profiles_router)
api_router.include_router(tags_router)
api_router.include_router(attachments_router)
