"""US4 review: the cron job starts with only its own settings, and rejects a bad batch size."""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.jobs.config import JobSettings

JOB_ONLY = {
    "SUPABASE_URL": "http://127.0.0.1:54321",
    "SERVICE_DATABASE_URL": "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
    "SUPABASE_SECRET_KEY": "sb_secret_test",
}


@pytest.fixture
def job_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("DATABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "CLEANUP_BATCH_SIZE"):
        monkeypatch.delenv(name, raising=False)
    for name, value in JOB_ONLY.items():
        monkeypatch.setenv(name, value)


def test_the_job_needs_no_web_only_settings(job_env: None) -> None:
    settings = JobSettings(_env_file=None)  # type: ignore[call-arg]
    assert settings.supabase_base_url == "http://127.0.0.1:54321"
    assert settings.cleanup_batch_size == 100


@pytest.mark.parametrize("size", ["0", "-1", "1001"])
def test_a_batch_size_out_of_range_is_rejected(
    job_env: None, monkeypatch: pytest.MonkeyPatch, size: str
) -> None:
    monkeypatch.setenv("CLEANUP_BATCH_SIZE", size)
    with pytest.raises(ValidationError):
        JobSettings(_env_file=None)  # type: ignore[call-arg]


def test_a_validation_error_never_prints_secret_values(
    job_env: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """US4 review round 2: a missing value must not leak the others into the cron log."""
    monkeypatch.delenv("SUPABASE_URL")
    with pytest.raises(ValidationError) as caught:
        JobSettings(_env_file=None)  # type: ignore[call-arg]
    message = str(caught.value)
    assert "sb_secret_test" not in message
    assert "postgres:postgres" not in message
    assert "supabase_url" in message  # still says what is wrong


def test_the_web_settings_hide_values_too(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.core.config import Settings

    monkeypatch.delenv("SUPABASE_URL", raising=False)
    monkeypatch.setenv("DATABASE_URL", "postgresql://u:hunter2@db/x")
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test")
    # pydantic shortens long values in the middle, so the last one would show in full.
    monkeypatch.setenv("SUPABASE_SECRET_KEY", "sb_secret_leaks")
    with pytest.raises(ValidationError) as caught:
        Settings(_env_file=None)  # type: ignore[call-arg]
    assert "hunter2" not in str(caught.value)
    assert "leaks" not in str(caught.value)


async def test_a_failing_step_raises_an_alert(
    job_env: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """US4 review round 2: a step that fails outright (database unreachable) must page."""
    from structlog.testing import capture_logs

    from app.jobs.run import run

    monkeypatch.setenv("SERVICE_DATABASE_URL", "postgresql://postgres:x@127.0.0.1:1/postgres")
    with capture_logs() as logs:
        ok = await run(JobSettings(_env_file=None))  # type: ignore[call-arg]
    assert ok is False
    failed = [log for log in logs if log["event"] == "job_step_failed"]
    assert failed and failed[0].get("alert") is True


@pytest.mark.parametrize("minutes", ["0", "5", "60", "64"])
def test_a_final_sweep_shorter_than_the_token_lifetime_is_rejected(
    job_env: None, monkeypatch: pytest.MonkeyPatch, minutes: str
) -> None:
    """US6 review: a sweep before old tokens expire could miss a late avatar upload."""
    monkeypatch.setenv("ACCOUNT_FINAL_SWEEP_DELAY_MINUTES", minutes)
    with pytest.raises(ValidationError):
        JobSettings(_env_file=None)  # type: ignore[call-arg]


def test_the_final_sweep_defaults_to_65_minutes(job_env: None) -> None:
    assert JobSettings(_env_file=None).account_final_sweep_delay_minutes == 65  # type: ignore[call-arg]
