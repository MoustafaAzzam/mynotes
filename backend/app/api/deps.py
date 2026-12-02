"""Shared FastAPI dependencies."""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy.exc import DBAPIError, InterfaceError, OperationalError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core.config import Settings
from app.core.db import user_transaction
from app.core.exceptions import ServiceUnavailable
from app.core.security import CurrentUserDep


def get_settings_dep(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def get_engine(request: Request) -> AsyncEngine:
    engine: AsyncEngine = request.app.state.engine
    return engine


async def get_user_tx(
    user: CurrentUserDep,
    engine: Annotated[AsyncEngine, Depends(get_engine)],
    settings: Annotated[Settings, Depends(get_settings_dep)],
) -> AsyncIterator[AsyncConnection]:
    """`user_tx`: one transaction per request, executing as the verified user (research R2).

    Connection failures and timeouts map to 503 SERVICE_UNAVAILABLE (research R19). Writes are
    never retried here; the client decides.
    """
    try:
        async with user_transaction(engine, user.claims, settings.db_statement_timeout) as conn:
            yield conn
    except (OperationalError, InterfaceError, OSError, TimeoutError) as exc:
        raise ServiceUnavailable() from exc
    except DBAPIError as exc:
        if getattr(exc, "connection_invalidated", False):
            raise ServiceUnavailable() from exc
        raise


UserTx = Annotated[AsyncConnection, Depends(get_user_tx)]
SettingsDep = Annotated[Settings, Depends(get_settings_dep)]
