"""Error envelope and centralized exception handling (T021; research R14, backend-spec §4).

Every error response is `{"error": {"code", "message", "details", "request_id"}}` with
`application/json`. FastAPI's default `HTTPException` and `RequestValidationError` responses
are overridden. Stack traces, SQL, secrets and other users' data never reach the client.
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime
from typing import Any, ClassVar

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.logging import get_logger, new_request_id, request_id_var

log = get_logger("mynotes.errors")


class AppError(Exception):
    """Base class for errors that map to the public error envelope."""

    status_code: ClassVar[int] = 500
    code: ClassVar[str] = "INTERNAL_ERROR"
    default_message: ClassVar[str] = "Something went wrong. Please try again."

    def __init__(
        self,
        message: str | None = None,
        *,
        details: Mapping[str, Any] | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> None:
        self.message = message or self.default_message
        self.details: dict[str, Any] = dict(details or {})
        self.headers: dict[str, str] = dict(headers or {})
        super().__init__(self.message)


class ValidationAppError(AppError):
    status_code = 422
    code = "VALIDATION_ERROR"
    default_message = "Some fields are invalid."

    def __init__(self, fields: list[dict[str, str]], message: str | None = None) -> None:
        super().__init__(message, details={"fields": fields})


class Unauthorized(AppError):
    status_code = 401
    code = "UNAUTHORIZED"
    default_message = "Authentication is required."

    def __init__(self, message: str | None = None) -> None:
        super().__init__(message, headers={"WWW-Authenticate": "Bearer"})


class AccountDeleted(AppError):
    status_code = 401
    code = "ACCOUNT_DELETED"
    default_message = "This account has been deleted."


class NotFound(AppError):
    status_code = 404
    code = "NOT_FOUND"
    default_message = "Not found."


class NoteVersionConflict(AppError):
    status_code = 409
    code = "NOTE_VERSION_CONFLICT"
    default_message = "The note has changed since it was loaded."

    def __init__(self, current_version: int, current_updated_at: datetime) -> None:
        super().__init__(
            details={
                "current_version": current_version,
                "current_updated_at": current_updated_at.isoformat(),
            }
        )


class DuplicateTag(AppError):
    status_code = 409
    code = "DUPLICATE_TAG"
    default_message = "A tag with this name already exists."


class AttachmentLimit(AppError):
    status_code = 409
    code = "ATTACHMENT_LIMIT"
    default_message = "A note can have at most 20 attachments."


class AttachmentNotPending(AppError):
    status_code = 409
    code = "ATTACHMENT_NOT_PENDING"
    default_message = "Only attachments that have not been saved with a note can be discarded."


class PreconditionRequired(AppError):
    status_code = 428
    code = "PRECONDITION_REQUIRED"
    default_message = "The If-Match header with the note version is required."


class PayloadTooLarge(AppError):
    status_code = 413
    code = "PAYLOAD_TOO_LARGE"
    default_message = "The request is too large."


class UnsupportedMediaType(AppError):
    status_code = 415
    code = "UNSUPPORTED_MEDIA_TYPE"
    default_message = "This file type is not allowed."


class RateLimited(AppError):
    status_code = 429
    code = "RATE_LIMITED"
    default_message = "Too many requests. Please wait and try again."

    def __init__(self, retry_after_seconds: int) -> None:
        retry_after_seconds = max(1, int(retry_after_seconds))
        super().__init__(
            details={"retry_after_seconds": retry_after_seconds},
            headers={"Retry-After": str(retry_after_seconds)},
        )


class ServiceUnavailable(AppError):
    status_code = 503
    code = "SERVICE_UNAVAILABLE"
    default_message = "The service is temporarily unavailable. Please try again."

    def __init__(self, message: str | None = None, *, retry_after_seconds: int | None = None):
        headers = {"Retry-After": str(retry_after_seconds)} if retry_after_seconds else None
        super().__init__(message, headers=headers)


class InternalError(AppError):
    """500. The message is always generic."""


# Status codes that FastAPI/Starlette may raise on their own, mapped to envelope codes.
_HTTP_STATUS_CODES: dict[int, tuple[str, str]] = {
    401: ("UNAUTHORIZED", Unauthorized.default_message),
    403: ("NOT_FOUND", NotFound.default_message),  # never reveal existence
    404: ("NOT_FOUND", NotFound.default_message),
    405: ("NOT_FOUND", NotFound.default_message),
    413: ("PAYLOAD_TOO_LARGE", PayloadTooLarge.default_message),
    415: ("UNSUPPORTED_MEDIA_TYPE", UnsupportedMediaType.default_message),
    422: ("VALIDATION_ERROR", ValidationAppError.default_message),
    428: ("PRECONDITION_REQUIRED", PreconditionRequired.default_message),
    429: ("RATE_LIMITED", RateLimited.default_message),
    503: ("SERVICE_UNAVAILABLE", ServiceUnavailable.default_message),
}


def _current_request_id() -> str:
    return request_id_var.get() or new_request_id()


def error_response(
    status_code: int,
    code: str,
    message: str,
    details: Mapping[str, Any] | None = None,
    headers: Mapping[str, str] | None = None,
) -> JSONResponse:
    rid = _current_request_id()
    body = {
        "error": {
            "code": code,
            "message": message,
            "details": dict(details or {}),
            "request_id": rid,
        }
    }
    return JSONResponse(status_code=status_code, content=body, headers=dict(headers or {}))


def _field_name(loc: tuple[int | str, ...]) -> str:
    # Drop the location prefix ("body", "query", "path", "header").
    parts = (
        [str(p) for p in loc[1:]]
        if loc and loc[0] in {"body", "query", "path", "header"}
        else [str(p) for p in loc]
    )
    return ".".join(parts) or "request"


def _validation_fields(exc: RequestValidationError) -> list[dict[str, str]]:
    fields: list[dict[str, str]] = []
    for err in exc.errors():
        # `msg` is Pydantic's description; the offending input value is never echoed back.
        fields.append(
            {"field": _field_name(tuple(err.get("loc", ()))), "message": err.get("msg", "")}
        )
    return fields


async def _app_error_handler(_request: Request, exc: Exception) -> JSONResponse:
    if not isinstance(exc, AppError):
        raise exc
    if exc.status_code >= 500:
        log.error("app_error", code=exc.code, status=exc.status_code)
    return error_response(exc.status_code, exc.code, exc.message, exc.details, exc.headers)


async def _http_exception_handler(_request: Request, exc: Exception) -> JSONResponse:
    if not isinstance(exc, StarletteHTTPException):
        raise exc
    status = exc.status_code
    if status in _HTTP_STATUS_CODES:
        code, message = _HTTP_STATUS_CODES[status]
    elif 400 <= status < 500:
        # Other client errors raised by the framework (e.g. 400 for an unparsable body or a
        # malformed multipart request) stay client errors: 422 VALIDATION_ERROR, never 500.
        status, code, message = 422, "VALIDATION_ERROR", "The request is invalid."
    else:
        status, code, message = 500, "INTERNAL_ERROR", AppError.default_message
    if status in (403, 405):
        # No existence leak, and the contract has no METHOD_NOT_ALLOWED code.
        status = 404
    headers = {k: v for k, v in (exc.headers or {}).items() if k.lower() != "allow"}
    return error_response(status, code, message, headers=headers)


async def _validation_exception_handler(_request: Request, exc: Exception) -> JSONResponse:
    if not isinstance(exc, RequestValidationError):
        raise exc
    return error_response(
        422,
        "VALIDATION_ERROR",
        ValidationAppError.default_message,
        {"fields": _validation_fields(exc)},
    )


async def _unhandled_exception_handler(_request: Request, exc: Exception) -> JSONResponse:
    # Log the exception type only: messages from drivers can contain SQL or values.
    log.error("unhandled_exception", exc_type=type(exc).__name__)
    return error_response(500, "INTERNAL_ERROR", AppError.default_message)


def register_exception_handlers(app: FastAPI) -> None:
    app.add_exception_handler(AppError, _app_error_handler)
    app.add_exception_handler(StarletteHTTPException, _http_exception_handler)
    app.add_exception_handler(RequestValidationError, _validation_exception_handler)
    app.add_exception_handler(Exception, _unhandled_exception_handler)
