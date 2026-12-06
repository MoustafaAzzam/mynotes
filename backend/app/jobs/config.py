"""Settings for the cron job (research R18): the web settings plus the two privileged values
that only the job may hold."""

from __future__ import annotations

from pydantic import SecretStr

from app.core.config import Settings


class JobSettings(Settings):
    service_database_url: SecretStr
    supabase_secret_key: SecretStr  # required here (the web service refuses to start with it)
    cleanup_batch_size: int = 100
