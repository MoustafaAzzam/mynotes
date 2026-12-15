"""US5 review: the upload limit can't exceed the bucket's own 10 MiB limit."""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.core.config import MIB, Settings

BASE = {
    "supabase_url": "http://127.0.0.1:54321",
    "supabase_publishable_key": "sb_publishable_test",
    "database_url": "postgresql://u:p@127.0.0.1/db",
}


def test_the_upload_limit_defaults_to_the_bucket_limit() -> None:
    assert Settings(_env_file=None, **BASE).attach_max_bytes == 10 * MIB  # type: ignore[call-arg]


def test_a_limit_above_the_bucket_limit_is_refused() -> None:
    with pytest.raises(ValidationError):
        Settings(_env_file=None, attach_max_bytes=10 * MIB + 1, **BASE)  # type: ignore[call-arg]
