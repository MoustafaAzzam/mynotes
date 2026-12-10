"""Application settings (T019; research R18, Art. V.6).

Settings are read from the environment (and `backend/.env` locally) and validated at startup.
Missing or invalid values stop the process immediately.
"""

from __future__ import annotations

from functools import lru_cache
from typing import Annotated, Literal

from pydantic import AnyHttpUrl, Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

MIB = 1024 * 1024


class ConfigError(RuntimeError):
    """Raised when the configuration is unsafe for the process that loads it."""


class Settings(BaseSettings):
    """Settings for the API web service."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
        hide_input_in_errors=True,  # a validation error must never print secret values
    )

    environment: Literal["local", "test", "production"] = "local"

    # Postgres as the least-privilege `mynotes_api` role, through the transaction pooler.
    database_url: SecretStr

    supabase_url: AnyHttpUrl
    supabase_publishable_key: SecretStr

    # Present only on the cron job; the web service refuses to start with it (research R18).
    supabase_secret_key: SecretStr | None = None
    # Likewise the owner database URL (bypasses RLS): read only to refuse it.
    service_database_url: SecretStr | None = None

    cors_origins: Annotated[list[str], NoDecode] = Field(default_factory=list)

    # At most the bucket's own limit (migration 20261202000800, 10 MiB): a larger value would
    # pass the API's checks and then fail at Storage (US5 review).
    attach_max_bytes: int = Field(default=10 * MIB, gt=0, le=10 * MIB)
    avatar_max_bytes: int = Field(default=2 * MIB, gt=0, le=10 * MIB)
    json_body_max_bytes: int = Field(default=2 * MIB, gt=0, le=10 * MIB)

    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"

    # Timeouts in seconds (research R19).
    db_connect_timeout: float = 5.0
    db_statement_timeout: str = "10s"
    jwks_timeout: float = 3.0
    jwks_cache_ttl: float = 600.0

    @field_validator("cors_origins", mode="before")
    @classmethod
    def _split_origins(cls, value: object) -> object:
        if isinstance(value, str):
            return [origin.strip() for origin in value.split(",") if origin.strip()]
        return value

    @field_validator("cors_origins")
    @classmethod
    def _no_wildcards(cls, value: list[str]) -> list[str]:
        for origin in value:
            if "*" in origin:
                raise ValueError(
                    "CORS_ORIGINS must list explicit origins; wildcards are not allowed"
                )
            if not origin.startswith(("http://", "https://")):
                raise ValueError(f"invalid origin: {origin!r}")
        return [origin.rstrip("/") for origin in value]

    @property
    def supabase_base_url(self) -> str:
        return str(self.supabase_url).rstrip("/")

    @property
    def jwt_issuer(self) -> str:
        return f"{self.supabase_base_url}/auth/v1"

    @property
    def jwks_url(self) -> str:
        return f"{self.supabase_base_url}/auth/v1/.well-known/jwks.json"

    def assert_safe_for_web(self) -> None:
        """The web process must never hold privileged credentials (research R18)."""
        for name, value in (
            ("SUPABASE_SECRET_KEY", self.supabase_secret_key),
            ("SERVICE_DATABASE_URL", self.service_database_url),
        ):
            if value is not None and value.get_secret_value():  # blank counts as unset
                raise ConfigError(
                    f"{name} is set: it belongs to the cron job only. "
                    "Remove it from the web service environment."
                )


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Load and validate settings once per process."""
    return Settings()  # values come from the environment
