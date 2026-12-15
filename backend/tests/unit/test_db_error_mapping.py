"""US2 review: database rule violations become 422 VALIDATION_ERROR, other errors pass through."""

from __future__ import annotations

from sqlalchemy.exc import DBAPIError

from app.api.deps import db_error_to_app_error
from app.core.exceptions import ValidationAppError


class _Orig(Exception):
    def __init__(self, sqlstate: str) -> None:
        super().__init__("driver message with values")
        self.sqlstate = sqlstate


def _error(sqlstate: str) -> DBAPIError:
    return DBAPIError("update app.notes ...", {}, _Orig(sqlstate))


def test_check_violation_is_a_validation_error_without_driver_text() -> None:
    mapped = db_error_to_app_error(_error("23514"))
    assert isinstance(mapped, ValidationAppError)
    assert "driver message" not in str(mapped.details)


def test_not_null_violation_is_a_validation_error() -> None:
    assert isinstance(db_error_to_app_error(_error("23502")), ValidationAppError)


def test_foreign_key_violation_is_not_found() -> None:
    from app.core.exceptions import NotFound

    assert isinstance(db_error_to_app_error(_error("23503")), NotFound)


def test_other_errors_are_not_mapped() -> None:
    assert db_error_to_app_error(_error("40001")) is None
    assert db_error_to_app_error(_error("42501")) is None
