"""Reading database error details from SQLAlchemy-wrapped driver errors."""

from __future__ import annotations

from sqlalchemy.exc import DBAPIError


def sqlstate_of(exc: DBAPIError) -> str | None:
    """The SQLSTATE code, whichever attribute the driver adapter exposes."""
    orig = exc.orig
    code = getattr(orig, "sqlstate", None) or getattr(orig, "pgcode", None)
    return str(code) if code else None
