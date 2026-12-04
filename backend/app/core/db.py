"""Database access with a per-transaction RLS context (T022; research R2 / ADR-0001, R19).

The API connects as `mynotes_api` (NOINHERIT, no table privileges of its own) through the
transaction pooler. Every request that touches user data runs inside `user_tx`, which opens ONE
transaction and, before anything else, switches to the `authenticated` role and installs the
verified JWT claims with transaction-local `set_config(..., true)`. RLS policies
(`user_id = auth.uid()`) therefore evaluate as that user, and the settings vanish at commit or
rollback, so they cannot leak to the next transaction on a pooled connection.
"""

from __future__ import annotations

import json
import uuid
from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager
from typing import Any

from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, create_async_engine

from app.core.config import Settings

_SET_CONTEXT = text(
    "select set_config('role', 'authenticated', true),"
    " set_config('request.jwt.claims', :claims, true),"
    " set_config('statement_timeout', :timeout, true)"
)


def _prepared_statement_name() -> str:
    # The transaction pooler may hand each transaction a different server connection, so
    # prepared statement names must never collide (research R2).
    return f"__mynotes_{uuid.uuid4().hex}__"


def create_engine(settings: Settings, *, pool_size: int = 5) -> AsyncEngine:
    url = make_url(settings.database_url.get_secret_value())
    if url.drivername in {"postgresql", "postgres"}:
        url = url.set(drivername="postgresql+asyncpg")
    # Disable SQLAlchemy's own prepared-statement cache as well as asyncpg's (pooler-safe).
    url = url.update_query_dict({"prepared_statement_cache_size": "0"})
    return create_async_engine(
        url,
        pool_size=pool_size,
        max_overflow=0,
        pool_pre_ping=True,
        pool_recycle=300,
        connect_args={
            "statement_cache_size": 0,
            "prepared_statement_name_func": _prepared_statement_name,
            "timeout": settings.db_connect_timeout,
            "server_settings": {"application_name": "mynotes-api"},
        },
    )


@asynccontextmanager
async def user_transaction(
    engine: AsyncEngine, claims: Mapping[str, Any], statement_timeout: str = "10s"
) -> AsyncIterator[AsyncConnection]:
    """One transaction executing as the verified user (RLS applies).

    Commits on success and rolls back on any exception.
    """
    async with engine.begin() as conn:
        await conn.execute(
            _SET_CONTEXT,
            {
                "claims": json.dumps(dict(claims), separators=(",", ":")),
                "timeout": statement_timeout,
            },
        )
        yield conn
