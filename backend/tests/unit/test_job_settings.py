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
