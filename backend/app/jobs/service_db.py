"""The privileged database engine for jobs (T102; research R2, R10).

`SERVICE_DATABASE_URL` connects as the database owner, which bypasses RLS. It exists only in
the cron job's environment and only `app/jobs/` imports this module; every privileged action
writes `app.audit_events`.
"""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import event
from sqlalchemy.engine import Connection, make_url
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine


def _prepared_statement_name() -> str:
    return f"__mynotes_job_{uuid.uuid4().hex}__"


def create_service_engine(
    url: str, *, connect_timeout: float = 5.0, statement_timeout: str = "60s"
) -> AsyncEngine:
    parsed = make_url(url)
    if parsed.drivername in {"postgresql", "postgres"}:
        parsed = parsed.set(drivername="postgresql+asyncpg")
    parsed = parsed.update_query_dict({"prepared_statement_cache_size": "0"})
    engine = create_async_engine(
        parsed,
        pool_size=2,
        max_overflow=0,
        pool_pre_ping=True,
        connect_args={
            "statement_cache_size": 0,  # pooler-safe, as for the API engine
            "prepared_statement_name_func": _prepared_statement_name,
            "timeout": connect_timeout,
            "server_settings": {"application_name": "mynotes-jobs"},
        },
    )

    # The timeout is set inside each transaction, as for the API engine: a pooler (PgBouncer,
    # Supavisor in transaction mode) may reject or not apply a startup parameter.
    @event.listens_for(engine.sync_engine, "begin")
    def _set_statement_timeout(conn: Connection, *_: Any) -> None:
        conn.exec_driver_sql(
            "select set_config('statement_timeout', $1, true)", (statement_timeout,)
        )

    return engine
