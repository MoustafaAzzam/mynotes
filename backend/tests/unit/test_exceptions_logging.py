"""T029 — error envelope on every path, and log redaction (research R14, FR-SEC-05)."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from datetime import UTC, datetime

import httpx
import pytest
import structlog
from fastapi import FastAPI
from pydantic import BaseModel, Field

from app.core import exceptions as exc
from app.core.logging import REDACTED, get_logger, redact_processor
from app.main import create_app
from tests.conftest import MockJWKS, install_jwks, make_settings

SECRET_TITLE = "my secret diary title"
SECRET_BODY = "confidential note body"


class Payload(BaseModel):
    title: str = Field(min_length=1, max_length=5)


@pytest.fixture
def app(mock_jwks: MockJWKS) -> FastAPI:
    application = create_app(make_settings(json_body_max_bytes=1024))
    install_jwks(application, mock_jwks.client())

    @application.get("/api/v1/_raise/{name}")
    async def raise_named(name: str) -> None:
        errors: dict[str, exc.AppError] = {
            "conflict": exc.NoteVersionConflict(4, datetime(2026, 12, 2, tzinfo=UTC)),
            "dup": exc.DuplicateTag(),
            "limit": exc.AttachmentLimit(),
            "pending": exc.AttachmentNotPending(),
            "precondition": exc.PreconditionRequired(),
            "large": exc.PayloadTooLarge(),
            "media": exc.UnsupportedMediaType(),
            "rate": exc.RateLimited(17),
            "unavailable": exc.ServiceUnavailable(retry_after_seconds=5),
            "notfound": exc.NotFound(),
            "deleted": exc.AccountDeleted(),
        }
        raise errors[name]

    @application.get("/api/v1/_crash")
    async def crash() -> None:
        raise RuntimeError("select * from app.notes where secret = 'leak'")

    @application.post("/api/v1/_validate")
    async def validate(body: Payload) -> dict[str, str]:
        return {"title": body.title}

    return application


@pytest.fixture
async def client(app: FastAPI) -> AsyncIterator[httpx.AsyncClient]:
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://api.test") as c:
        yield c


def _envelope(resp: httpx.Response) -> dict[str, object]:
    assert resp.headers["content-type"].startswith("application/json")
    body = resp.json()
    assert set(body) == {"error"}
    err = body["error"]
    assert set(err) == {"code", "message", "details", "request_id"}
    assert err["request_id"] == resp.headers["x-request-id"]
    assert isinstance(err["details"], dict)
    return err  # type: ignore[no-any-return]


@pytest.mark.parametrize(
    ("name", "status", "code"),
    [
        ("conflict", 409, "NOTE_VERSION_CONFLICT"),
        ("dup", 409, "DUPLICATE_TAG"),
        ("limit", 409, "ATTACHMENT_LIMIT"),
        ("pending", 409, "ATTACHMENT_NOT_PENDING"),
        ("precondition", 428, "PRECONDITION_REQUIRED"),
        ("large", 413, "PAYLOAD_TOO_LARGE"),
        ("media", 415, "UNSUPPORTED_MEDIA_TYPE"),
        ("rate", 429, "RATE_LIMITED"),
        ("unavailable", 503, "SERVICE_UNAVAILABLE"),
        ("notfound", 404, "NOT_FOUND"),
        ("deleted", 401, "ACCOUNT_DELETED"),
    ],
)
async def test_app_errors_use_envelope(
    client: httpx.AsyncClient, name: str, status: int, code: str
) -> None:
    resp = await client.get(f"/api/v1/_raise/{name}")
    assert resp.status_code == status
    assert _envelope(resp)["code"] == code


async def test_conflict_details(client: httpx.AsyncClient) -> None:
    err = _envelope(await client.get("/api/v1/_raise/conflict"))
    assert err["details"] == {
        "current_version": 4,
        "current_updated_at": "2026-12-02T00:00:00+00:00",
    }


async def test_rate_limited_details_and_header(client: httpx.AsyncClient) -> None:
    resp = await client.get("/api/v1/_raise/rate")
    assert _envelope(resp)["details"] == {"retry_after_seconds": 17}
    assert resp.headers["retry-after"] == "17"


async def test_unknown_route_is_not_found_envelope(client: httpx.AsyncClient) -> None:
    resp = await client.get("/api/v1/does-not-exist")
    assert resp.status_code == 404
    assert _envelope(resp)["code"] == "NOT_FOUND"


async def test_wrong_method_is_not_found_envelope(client: httpx.AsyncClient) -> None:
    resp = await client.delete("/api/v1/health")
    assert resp.status_code == 404
    assert _envelope(resp)["code"] == "NOT_FOUND"


async def test_validation_error_lists_fields_without_echoing_input(
    client: httpx.AsyncClient,
) -> None:
    resp = await client.post("/api/v1/_validate", json={"title": "far too long"})
    assert resp.status_code == 422
    err = _envelope(resp)
    assert err["code"] == "VALIDATION_ERROR"
    fields = err["details"]["fields"]  # type: ignore[index]
    assert fields[0]["field"] == "title"
    assert "far too long" not in resp.text


async def test_unhandled_exception_is_generic_500(client: httpx.AsyncClient) -> None:
    resp = await client.get("/api/v1/_crash")
    assert resp.status_code == 500
    err = _envelope(resp)
    assert err["code"] == "INTERNAL_ERROR"
    assert "select" not in resp.text and "leak" not in resp.text
    assert "Traceback" not in resp.text


async def test_json_body_cap_returns_413(client: httpx.AsyncClient) -> None:
    resp = await client.post(
        "/api/v1/_validate",
        content=b'{"title":"' + b"x" * 2000 + b'"}',
        headers={"content-type": "application/json"},
    )
    assert resp.status_code == 413
    assert _envelope(resp)["code"] == "PAYLOAD_TOO_LARGE"


async def test_incoming_request_id_is_echoed(client: httpx.AsyncClient) -> None:
    resp = await client.get("/api/v1/_raise/notfound", headers={"X-Request-ID": "abc-123"})
    assert resp.headers["x-request-id"] == "abc-123"
    assert _envelope(resp)["request_id"] == "abc-123"


async def test_malformed_request_id_is_replaced(client: httpx.AsyncClient) -> None:
    resp = await client.get("/api/v1/health", headers={"X-Request-ID": "bad id\twith spaces"})
    assert resp.headers["x-request-id"] != "bad id\twith spaces"
    assert len(resp.headers["x-request-id"]) == 32


async def test_api_responses_carry_security_headers(client: httpx.AsyncClient) -> None:
    resp = await client.get("/api/v1/health")
    assert resp.status_code == 200
    assert resp.headers["cache-control"] == "no-store"
    assert resp.headers["x-content-type-options"] == "nosniff"
    assert resp.headers["referrer-policy"] == "no-referrer"
    assert "max-age" in resp.headers["strict-transport-security"]


async def test_cors_allows_only_configured_origin(client: httpx.AsyncClient) -> None:
    ok = await client.get("/api/v1/health", headers={"Origin": "http://localhost:3000"})
    assert ok.headers.get("access-control-allow-origin") == "http://localhost:3000"
    evil = await client.get("/api/v1/health", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in evil.headers


# ---------------------------------------------------------------------- log redaction ------


def test_redact_processor_removes_sensitive_keys_recursively() -> None:
    event = {
        "event": "x",
        "authorization": "Bearer abc",
        "Cookie": "sb=1",
        "password": "hunter2",
        "access_token": "tok",
        "refresh_token": "tok",
        "content": {"type": "doc"},
        "content_text": SECRET_BODY,
        "title": SECRET_TITLE,
        "nested": {"headers": {"authorization": "Bearer abc"}, "items": [{"token": "t"}]},
        "note_id": "keep-me",
    }
    out = redact_processor(None, "info", dict(event))
    for key in (
        "authorization",
        "Cookie",
        "password",
        "access_token",
        "refresh_token",
        "content",
        "content_text",
        "title",
    ):
        assert out[key] == REDACTED, key
    assert out["nested"]["headers"]["authorization"] == REDACTED
    assert out["nested"]["items"][0]["token"] == REDACTED
    assert out["note_id"] == "keep-me"


async def test_sensitive_values_never_reach_captured_logs(
    client: httpx.AsyncClient, capsys: pytest.CaptureFixture[str]
) -> None:
    log = get_logger("test")
    log.info("saving", title=SECRET_TITLE, content_text=SECRET_BODY, authorization="Bearer zzz")
    await client.get(
        "/api/v1/_raise/notfound?q=" + SECRET_TITLE.replace(" ", "+"),
        headers={"Authorization": "Bearer should-not-be-logged"},
    )
    out = capsys.readouterr().out
    assert out, "expected log output"
    for line in out.strip().splitlines():
        json.loads(line)  # every line is JSON
    assert SECRET_TITLE not in out
    assert SECRET_BODY not in out
    assert "zzz" not in out
    assert "should-not-be-logged" not in out
    assert '"route": "/api/v1/_raise/{name}"' in out


def test_structlog_is_configured_for_json() -> None:
    assert structlog.is_configured()
