"""US4 review round 6: the job refuses a key that is not a service key, and the web service
refuses the owner database URL."""

from __future__ import annotations

import base64
import json

import pytest

from app.core.config import ConfigError, Settings
from app.jobs.config import is_service_key


def _jwt(role: str) -> str:
    def part(data: dict[str, str]) -> str:
        return base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip("=")

    return f"{part({'alg': 'HS256'})}.{part({'role': role})}.signature"


@pytest.mark.parametrize(
    ("key", "ok"),
    [
        ("sb_secret_N7UND0UgjKTVK", True),
        (_jwt("service_role"), True),
        ("sb_publishable_ACJWlzQHlZjBrE", False),  # acts as anon: objects are hidden
        (_jwt("anon"), False),
        ("not-a-key", False),
        ("a.b.c", False),
    ],
)
def test_only_a_service_key_is_accepted(key: str, ok: bool) -> None:
    assert is_service_key(key) is ok


def test_the_web_service_refuses_the_owner_database_url(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DATABASE_URL", "postgresql://mynotes_api:x@db/postgres")
    monkeypatch.setenv("SUPABASE_URL", "http://127.0.0.1:54321")
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test")
    monkeypatch.delenv("SUPABASE_SECRET_KEY", raising=False)
    monkeypatch.setenv("SERVICE_DATABASE_URL", "postgresql://postgres:x@db/postgres")
    settings = Settings(_env_file=None)  # type: ignore[call-arg]
    with pytest.raises(ConfigError, match="SERVICE_DATABASE_URL"):
        settings.assert_safe_for_web()
