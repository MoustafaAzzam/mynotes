"""Structured logging with redaction and request correlation (T020; research R14, FR-SEC-05).

* JSON logs via structlog, one line per event.
* `X-Request-ID` is accepted (if well-formed) or generated, bound to every log line of the
  request and echoed in the response.
* A redaction processor removes credentials and note data from every event, however deeply
  nested. Request and response bodies and query strings are never logged.
"""

from __future__ import annotations

import logging
import re
import sys
import time
import uuid
from collections.abc import Mapping, MutableMapping
from contextvars import ContextVar
from typing import Any

import structlog
from starlette.types import ASGIApp, Message, Receive, Scope, Send

REQUEST_ID_HEADER = "x-request-id"
_REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._\-]{1,128}$")

request_id_var: ContextVar[str | None] = ContextVar("request_id", default=None)

REDACTED = "[REDACTED]"
_EXACT_KEYS = frozenset({"authorization", "cookie", "set-cookie", "password", "title"})
_SUBSTRINGS = ("token", "password", "secret", "apikey", "api_key")


def _is_sensitive(key: str) -> bool:
    k = key.lower()
    return k in _EXACT_KEYS or k.startswith("content") or any(s in k for s in _SUBSTRINGS)


def _redact(value: Any) -> Any:
    if isinstance(value, Mapping):
        return {
            k: (REDACTED if isinstance(k, str) and _is_sensitive(k) else _redact(v))
            for k, v in value.items()
        }
    if isinstance(value, list | tuple):
        return type(value)(_redact(v) for v in value)
    return value


def redact_processor(
    _logger: Any, _method: str, event_dict: MutableMapping[str, Any]
) -> MutableMapping[str, Any]:
    """structlog processor: replace sensitive keys anywhere in the event."""
    for key in list(event_dict.keys()):
        if key == "event":
            continue
        if _is_sensitive(key):
            event_dict[key] = REDACTED
        else:
            event_dict[key] = _redact(event_dict[key])
    return event_dict


def _add_request_id(
    _logger: Any, _method: str, event_dict: MutableMapping[str, Any]
) -> MutableMapping[str, Any]:
    rid = request_id_var.get()
    if rid is not None:
        event_dict.setdefault("request_id", rid)
    return event_dict


def configure_logging(level: str = "INFO") -> None:
    """Configure structlog and the stdlib root logger to emit redacted JSON to stdout."""
    shared: list[Any] = [
        structlog.contextvars.merge_contextvars,
        _add_request_id,
        structlog.stdlib.add_log_level,
        structlog.processors.TimeStamper(fmt="iso", utc=True),
        structlog.processors.format_exc_info,
        redact_processor,
    ]
    structlog.configure(
        processors=[*shared, structlog.processors.JSONRenderer()],
        wrapper_class=structlog.make_filtering_bound_logger(logging.getLevelName(level)),
        logger_factory=structlog.PrintLoggerFactory(file=sys.stdout),
        cache_logger_on_first_use=False,
    )
    # Route stdlib logs (uvicorn, sqlalchemy, httpx) through the same JSON pipeline.
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(
        structlog.stdlib.ProcessorFormatter(
            processors=[
                structlog.stdlib.ProcessorFormatter.remove_processors_meta,
                structlog.processors.JSONRenderer(),
            ],
            foreign_pre_chain=shared,
        )
    )
    root = logging.getLogger()
    root.handlers = [handler]
    root.setLevel(level)
    # uvicorn's access log would print raw paths with query strings; we log our own.
    logging.getLogger("uvicorn.access").disabled = True
    logging.getLogger("httpx").setLevel(logging.WARNING)


def get_logger(name: str | None = None) -> structlog.stdlib.BoundLogger:
    return structlog.get_logger(name)  # type: ignore[no-any-return]


def new_request_id() -> str:
    return uuid.uuid4().hex


class RequestContextMiddleware:
    """Pure ASGI middleware: request id + one access-log line per request (no bodies, no query)."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app
        self.log = get_logger("mynotes.access")

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        incoming = None
        for name, value in scope.get("headers", []):
            if name == b"x-request-id":
                incoming = value.decode("latin-1")
                break
        rid = incoming if incoming and _REQUEST_ID_RE.match(incoming) else new_request_id()
        token = request_id_var.set(rid)
        start = time.perf_counter()
        status = 500
        started = False

        async def send_wrapper(message: Message) -> None:
            nonlocal status, started
            if message["type"] == "http.response.start":
                started = True
                status = message["status"]
                headers = list(message.get("headers", []))
                headers.append((b"x-request-id", rid.encode("latin-1")))
                message["headers"] = headers
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        except Exception as exc:
            # Unhandled errors are answered here (not by Starlette's outer error middleware) so
            # the response keeps the envelope and the same request id as the log line.
            self.log.error("unhandled_exception", exc_type=type(exc).__name__)
            if started:
                raise
            from app.core.exceptions import AppError, error_response

            response = error_response(500, "INTERNAL_ERROR", AppError.default_message)
            await response(scope, receive, send_wrapper)
        finally:
            route = scope.get("route")
            self.log.info(
                "request",
                method=scope.get("method"),
                route=getattr(route, "path", None) or "unmatched",
                status=status,
                latency_ms=round((time.perf_counter() - start) * 1000, 1),
            )
            request_id_var.reset(token)


class UnhandledErrorMiddleware:
    """Innermost safety net: an unhandled exception becomes the generic 500 envelope.

    It sits inside the CORS and security-header middleware, so the browser can read the
    response and its request id. `RequestContextMiddleware` remains the outer fallback.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app
        self.log = get_logger("mynotes.errors")

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = False

        async def send_wrapper(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        except Exception as exc:
            if started:
                raise
            # Type only: driver messages can contain SQL or values.
            self.log.error("unhandled_exception", exc_type=type(exc).__name__)
            from app.core.exceptions import AppError, error_response

            response = error_response(500, "INTERNAL_ERROR", AppError.default_message)
            await response(scope, receive, send)
