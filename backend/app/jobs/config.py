"""Settings for the cron job (research R18): only what the job uses, so its environment needs
no web-only values (`DATABASE_URL`, the publishable key)."""

from __future__ import annotations

from typing import Literal

from pydantic import AnyHttpUrl, Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class JobSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
        hide_input_in_errors=True,  # a validation error must never print secret values
    )

    environment: Literal["local", "test", "production"] = "local"
    supabase_url: AnyHttpUrl
    # The two privileged values only the job may hold (the web service refuses the secret key).
    service_database_url: SecretStr
    supabase_secret_key: SecretStr
    cleanup_batch_size: int = Field(default=100, gt=0, le=1000)
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"

    @property
    def supabase_base_url(self) -> str:
        return str(self.supabase_url).rstrip("/")
