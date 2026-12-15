"""Settings for the cron job (research R18): only what the job uses, so its environment needs
no web-only values (`DATABASE_URL`, the publishable key)."""

from __future__ import annotations

import base64
import json
from typing import Literal

from pydantic import AnyHttpUrl, Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class JobSettings(BaseSettings):
    model_config = SettingsConfigDict(
        # The privileged values live in `.env.jobs` locally: the web service, which reads
        # `.env`, refuses to start while they are there (US4 review round 7).
        env_file=(".env", ".env.jobs"),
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
    # The account-deletion final sweep waits this long after the auth user is deleted: the
    # access-token lifetime (`jwt_expiry`, 1 h in supabase/config.jsonc) plus 5 min for clock
    # skew and leeway (research R11, T130). Shorter would let a late upload outlive the sweep,
    # so it is refused (US6 review). Raise it together with `jwt_expiry`.
    account_final_sweep_delay_minutes: int = Field(default=65, ge=65, le=24 * 60)
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"

    @field_validator("supabase_secret_key")
    @classmethod
    def _must_be_a_secret_key(cls, value: SecretStr) -> SecretStr:
        """Any other key acts as an ordinary user: Storage hides the objects and answers "no such
        object", so jobs would be marked done while the files stay (US4 review round 6)."""
        if not is_service_key(value.get_secret_value()):
            raise ValueError("must be a Supabase secret key (sb_secret_…) or service_role key")
        return value

    @property
    def supabase_base_url(self) -> str:
        return str(self.supabase_url).rstrip("/")


def is_service_key(key: str) -> bool:
    """A new-style secret key, or a legacy JWT key whose role is `service_role`."""
    if key.startswith("sb_secret_"):
        return True
    parts = key.split(".")
    if len(parts) != 3:
        return False
    try:
        payload = json.loads(base64.urlsafe_b64decode(parts[1] + "=" * (-len(parts[1]) % 4)))
    except ValueError:
        return False
    return isinstance(payload, dict) and payload.get("role") == "service_role"
