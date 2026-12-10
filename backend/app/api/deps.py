"""Shared FastAPI dependencies."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy.exc import DBAPIError, InterfaceError, OperationalError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core.config import Settings
from app.core.db import user_transaction
from app.core.db_errors import sqlstate_of
from app.core.exceptions import AppError, NotFound, ServiceUnavailable, ValidationAppError
from app.core.logging import get_logger
from app.core.security import CurrentUser, CurrentUserDep

log = get_logger("mynotes.db")


def get_settings_dep(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def get_engine(request: Request) -> AsyncEngine:
    engine: AsyncEngine = request.app.state.engine
    return engine


@asynccontextmanager
async def user_tx_scope(
    engine: AsyncEngine, user: CurrentUser, settings: Settings
) -> AsyncIterator[AsyncConnection]:
    """One transaction as the verified user (research R2), with errors mapped the API way.

    Connection failures and timeouts map to 503 SERVICE_UNAVAILABLE (research R19). Writes are
    never retried here; the client decides. Most routes use it through `UserTx`; a route that
    must commit part of its work before calling another service (uploads) opens its own.
    """
    try:
        async with user_transaction(engine, user.claims, settings.db_statement_timeout) as conn:
            yield conn
    except (OperationalError, InterfaceError, OSError, TimeoutError) as exc:
        raise ServiceUnavailable() from exc
    except DBAPIError as exc:
        if getattr(exc, "connection_invalidated", False):
            raise ServiceUnavailable() from exc
        mapped = db_error_to_app_error(exc)
        if mapped is not None:
            raise mapped from exc
        raise


async def get_user_tx(
    user: CurrentUserDep,
    engine: Annotated[AsyncEngine, Depends(get_engine)],
    settings: Annotated[Settings, Depends(get_settings_dep)],
) -> AsyncIterator[AsyncConnection]:
    """`user_tx`: one transaction per request, executing as the verified user."""
    async with user_tx_scope(engine, user, settings) as conn:
        yield conn


# SQLSTATE class 23 (integrity constraint violation) means the request's data broke a database
# rule the API should have caught first. It is the client's data, so 422, never a 500
# (US2 review). The constraint name and values are not echoed.
_DATA_RULE_SQLSTATES = frozenset({"23502", "23514"})  # not_null_violation, check_violation
_MAPPED_SQLSTATES = _DATA_RULE_SQLSTATES | {"23503"}


def db_error_to_app_error(exc: DBAPIError) -> AppError | None:
    sqlstate = sqlstate_of(exc)
    if sqlstate in _MAPPED_SQLSTATES:
        # Mapped errors are answered as the client's fault, but each one may hide an API bug
        # (a rule the API should have caught first), so it is logged, without values.
        cause = getattr(exc.orig, "__cause__", None)
        log.warning(
            "db_rule_violation",
            sqlstate=sqlstate,
            constraint=getattr(cause, "constraint_name", None),
            table=getattr(cause, "table_name", None),
        )
    if sqlstate == "23503":
        # foreign_key_violation: something the request refers to (a tag, a note) was deleted
        # by a concurrent request after it was checked. Same answer as when it never existed.
        return NotFound()
    if sqlstate in _DATA_RULE_SQLSTATES:
        return ValidationAppError(
            [
                {
                    "field": "request",
                    "message": "This change breaks a storage rule and can't be saved.",
                }
            ]
        )
    return None


# scope="function": the transaction commits (or fails with 503) BEFORE the response is sent.
# With the default "request" scope, FastAPI 0.165 runs exit code after the response, so a
# failed COMMIT would still have returned 200 (Phase 2 review finding).
UserTx = Annotated[AsyncConnection, Depends(get_user_tx, scope="function")]
SettingsDep = Annotated[Settings, Depends(get_settings_dep)]
EngineDep = Annotated[AsyncEngine, Depends(get_engine)]
