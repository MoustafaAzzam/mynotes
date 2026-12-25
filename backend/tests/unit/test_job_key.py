"""US4 review round 6: the job refuses a key that is not a service key, and the web service
refuses the owner database URL."""

from __future__ import annotations

import base64
import json
from pathlib import Path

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


def _web_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("SUPABASE_SECRET_KEY", "SERVICE_DATABASE_URL"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("DATABASE_URL", "postgresql://mynotes_api:x@db/postgres")
    monkeypatch.setenv("SUPABASE_URL", "http://127.0.0.1:54321")
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test")


def test_a_blank_privileged_variable_counts_as_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    """US4 review round 7: `SERVICE_DATABASE_URL=` holds no credential."""
    _web_env(monkeypatch)
    monkeypatch.setenv("SERVICE_DATABASE_URL", "")
    monkeypatch.setenv("SUPABASE_SECRET_KEY", "")
    Settings(_env_file=None).assert_safe_for_web()  # type: ignore[call-arg]


def test_the_job_reads_env_jobs_and_the_web_service_does_not(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """US4 review round 7: locally the privileged values live in .env.jobs, so the API, which
    reads only .env, still starts."""
    from app.jobs.config import JobSettings

    _web_env(monkeypatch)
    for name in ("SUPABASE_URL", "DATABASE_URL", "SUPABASE_PUBLISHABLE_KEY"):
        monkeypatch.delenv(name)
    monkeypatch.chdir(tmp_path)
    (tmp_path / ".env").write_text(
        "DATABASE_URL=postgresql://mynotes_api:x@db/postgres\n"
        "SUPABASE_URL=http://127.0.0.1:54321\n"
        "SUPABASE_PUBLISHABLE_KEY=sb_publishable_test\n",
        encoding="utf-8",
    )
    (tmp_path / ".env.jobs").write_text(
        "SERVICE_DATABASE_URL=postgresql://postgres:x@db/postgres\n"
        "SUPABASE_SECRET_KEY=sb_secret_local\n",
        encoding="utf-8",
    )
    Settings().assert_safe_for_web()  # type: ignore[call-arg]
    job = JobSettings()  # type: ignore[call-arg]
    assert job.supabase_secret_key.get_secret_value() == "sb_secret_local"
    assert job.supabase_base_url == "http://127.0.0.1:54321"
