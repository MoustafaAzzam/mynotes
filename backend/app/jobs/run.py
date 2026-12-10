"""Cron entrypoint: `python -m app.jobs.run` (T104; research R10; Render cron every 10 min).

Runs each step in turn and logs its counters. A failing step is logged and the next step
still runs; the process exits non-zero if any step failed, so the cron run shows as failed.
Steps: `purge_expired_staged` (US5), then `drain_cleanup_jobs`; `advance_account_deletions`
comes with US6.
"""

from __future__ import annotations

import asyncio
import sys
from collections.abc import Awaitable, Callable

from app.core.logging import configure_logging, get_logger
from app.integrations.supabase.storage import StorageClient
from app.jobs.cleanup import drain_cleanup_jobs
from app.jobs.config import JobSettings
from app.jobs.service_db import create_service_engine
from app.jobs.staged import purge_expired_staged

log = get_logger("app.jobs.run")


async def run(settings: JobSettings) -> bool:
    """True when every step succeeded."""
    engine = create_service_engine(settings.service_database_url.get_secret_value())
    storage = StorageClient.for_service(
        settings.supabase_base_url, settings.supabase_secret_key.get_secret_value()
    )
    steps: list[tuple[str, Callable[[], Awaitable[object]]]] = [
        # Purge first: the files of expired uploads are then deleted by the drain right after.
        ("purge_expired_staged", lambda: purge_expired_staged(engine)),
        (
            "drain_cleanup_jobs",
            lambda: drain_cleanup_jobs(engine, storage, batch_size=settings.cleanup_batch_size),
        ),
    ]
    ok = True
    try:
        for name, step in steps:
            try:
                await step()
            except Exception as exc:  # one step's failure must not hide the others
                ok = False
                log.error("job_step_failed", alert=True, step=name, error=type(exc).__name__)
    finally:
        await storage.aclose()
        await engine.dispose()
    return ok


def main() -> int:
    settings = JobSettings()  # validated from the environment; fails fast when incomplete
    configure_logging(settings.log_level)
    return 0 if asyncio.run(run(settings)) else 1


if __name__ == "__main__":
    sys.exit(main())
