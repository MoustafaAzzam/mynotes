"""Supabase Storage client (T103; research R9, R10, R19).

Two kinds of calls, kept apart:

- **User calls** (API web service): the publishable key plus the user's own JWT, so Storage
  policies apply as that user (e.g. signed URLs, with US5).
- **Service calls** (cleanup jobs only): the secret key, which bypasses Storage policies. The
  web service never holds it (`Settings.assert_safe_for_web`), so `for_service` is only reached
  from `app/jobs/`.

Timeouts: connect 3 s, read 15 s. Only idempotent calls are retried (at most 3 attempts,
exponential backoff with jitter) and only on timeouts, network errors, 429 and 5xx. Errors
surface as `StorageError` with a short stable code; raw upstream text is never logged or stored.
"""

from __future__ import annotations

import asyncio
import random
from collections.abc import Awaitable, Callable
from typing import Any
from urllib.parse import quote

import httpx

TIMEOUT = httpx.Timeout(15.0, connect=3.0)
MAX_ATTEMPTS = 3


class StorageError(Exception):
    """A Storage call failed. `code` is short and stable (e.g. `STORAGE_TIMEOUT`)."""

    def __init__(self, code: str, message: str = "") -> None:
        super().__init__(message or code)
        self.code = code


def _json_body(res: httpx.Response) -> dict[str, Any] | None:
    try:
        body = res.json()
    except ValueError:
        return None
    return body if isinstance(body, dict) else None


def _error_code(res: httpx.Response) -> str | None:
    body = _json_body(res)
    code = body.get("code") if body else None
    return code if isinstance(code, str) else None


def _is_missing_object(res: httpx.Response) -> bool:
    """Only Storage's own "no such object" answer counts (HTTP 400 or 404 with code
    `NoSuchKey`, or older versions' `error: not_found` without a code). A bare 404 is not
    trusted: a wrong base URL or a proxy answers that for every path, and believing it would
    mark jobs done while the files stay."""
    if res.status_code not in (400, 404):
        return False
    body = _json_body(res)
    if body is None:
        return False
    code = body.get("code")
    return code == "NoSuchKey" or (code is None and body.get("error") == "not_found")


# Failures after which the request may still have been carried out by Storage: the request was
# sent, and only the answer is missing or is a server error. Not a refused connection or a 429.
def _may_have_run(failure: BaseException | httpx.Response) -> bool:
    if isinstance(failure, httpx.Response):
        return failure.status_code >= 500
    return not isinstance(failure, (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout))


def _object_url_path(bucket: str, path: str) -> str:
    return f"/storage/v1/object/{quote(bucket, safe='')}/{quote(path, safe='/')}"


class StorageClient:
    def __init__(
        self,
        base_url: str,
        api_key: str,
        *,
        bearer: str | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._http = httpx.AsyncClient(
            base_url=base_url.rstrip("/"),
            timeout=TIMEOUT,
            transport=transport,
            headers={"apikey": api_key, "Authorization": f"Bearer {bearer or api_key}"},
        )
        self._sleep = sleep

    @classmethod
    def for_service(cls, base_url: str, secret_key: str, **kwargs: Any) -> StorageClient:
        """Secret-key client: cleanup jobs only (never the web service)."""
        return cls(base_url, secret_key, **kwargs)

    @classmethod
    def for_user(
        cls, base_url: str, publishable_key: str, access_token: str, **kwargs: Any
    ) -> StorageClient:
        """Acts as the signed-in user: Storage policies apply."""
        return cls(base_url, publishable_key, bearer=access_token, **kwargs)

    async def aclose(self) -> None:
        await self._http.aclose()

    async def __aenter__(self) -> StorageClient:
        return self

    async def __aexit__(self, *_: object) -> None:
        await self.aclose()

    async def _idempotent(
        self, method: str, url: str, **kwargs: Any
    ) -> tuple[httpx.Response, bool]:
        """Send with bounded retries; only for calls that are safe to repeat. Returns the final
        response and whether an earlier, failed attempt may still have been carried out."""
        earlier_may_have_run = False
        for attempt in range(1, MAX_ATTEMPTS + 1):
            failure: BaseException | httpx.Response
            try:
                res = await self._http.request(method, url, **kwargs)
            except httpx.TimeoutException as exc:
                code, failure = "STORAGE_TIMEOUT", exc
            except httpx.TransportError as exc:
                code, failure = "STORAGE_NETWORK", exc
            else:
                if res.status_code == 429:
                    code, failure = "STORAGE_RATE_LIMITED", res
                elif res.status_code >= 500:
                    code, failure = "STORAGE_5XX", res
                else:
                    return res, earlier_may_have_run
            earlier_may_have_run = earlier_may_have_run or _may_have_run(failure)
            if attempt == MAX_ATTEMPTS:
                raise StorageError(code)
            await self._sleep(0.2 * 2 ** (attempt - 1) * (1 + random.random()))  # noqa: S311 (jitter, not security)
        raise AssertionError("unreachable")  # pragma: no cover

    async def delete_object(self, bucket: str, path: str) -> bool:
        """Delete exactly this object. True if deleted, False if it was already gone.

        "Missing" after an attempt that may have been carried out (the request was sent, but its
        answer timed out or was a 5xx) most likely means that attempt deleted it, so it counts
        as deleted. False means no attempt of ours can have deleted it.
        """
        res, earlier_may_have_run = await self._idempotent("DELETE", _object_url_path(bucket, path))
        if res.is_success:
            return True
        if _is_missing_object(res):
            return earlier_may_have_run
        if _error_code(res) == "NoSuchBucket":
            raise StorageError("STORAGE_NO_BUCKET")
        if res.status_code in (401, 403):
            raise StorageError("STORAGE_AUTH")
        if res.status_code == 404:
            raise StorageError("STORAGE_UNEXPECTED_404")  # not Storage's own answer
        raise StorageError("STORAGE_4XX")

    async def create_signed_url(self, bucket: str, path: str, expires_in: int) -> str:
        """A time-limited download URL for one object (user calls; R9)."""
        res, _ = await self._idempotent(
            "POST",
            f"/storage/v1/object/sign/{quote(bucket, safe='')}/{quote(path, safe='/')}",
            json={"expiresIn": expires_in},
        )
        if _is_missing_object(res):
            raise StorageError("STORAGE_NOT_FOUND")
        if not res.is_success:
            raise StorageError("STORAGE_4XX")
        body = _json_body(res)
        signed = body.get("signedURL") if body else None
        if not isinstance(signed, str):
            raise StorageError("STORAGE_BAD_RESPONSE")
        return f"{self._http.base_url}/storage/v1{signed}"
