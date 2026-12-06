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


def _error_code(body: Any) -> str | None:
    return body.get("code") if isinstance(body, dict) else None


def _is_missing_object(res: httpx.Response) -> bool:
    """Storage reports a missing object as 404, or as 400 with code `NoSuchKey`."""
    if res.status_code == 404:
        return True
    if res.status_code == 400:
        try:
            return _error_code(res.json()) == "NoSuchKey"
        except ValueError:
            return False
    return False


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

    async def _idempotent(self, method: str, url: str, **kwargs: Any) -> tuple[httpx.Response, int]:
        """Send with bounded retries; only for calls that are safe to repeat. Returns the final
        response and how many attempts it took."""
        for attempt in range(1, MAX_ATTEMPTS + 1):
            try:
                res = await self._http.request(method, url, **kwargs)
            except httpx.TimeoutException:
                code = "STORAGE_TIMEOUT"
            except httpx.TransportError:
                code = "STORAGE_NETWORK"
            else:
                if res.status_code == 429:
                    code = "STORAGE_RATE_LIMITED"
                elif res.status_code >= 500:
                    code = "STORAGE_5XX"
                else:
                    return res, attempt
            if attempt == MAX_ATTEMPTS:
                raise StorageError(code)
            await self._sleep(0.2 * 2 ** (attempt - 1) * (1 + random.random()))  # noqa: S311 (jitter, not security)
        raise AssertionError("unreachable")  # pragma: no cover

    async def delete_object(self, bucket: str, path: str) -> bool:
        """Delete exactly this object. True if deleted, False if it was already gone.

        After a retry, "missing" most likely means an earlier attempt deleted it and only its
        answer was lost (timeout, 5xx), so that counts as deleted: False is reserved for an
        object the first attempt already found missing.
        """
        res, attempts = await self._idempotent("DELETE", _object_url_path(bucket, path))
        if res.is_success:
            return True
        if _is_missing_object(res):
            return attempts > 1
        if res.status_code == 400 and _safe_json_code(res) == "NoSuchBucket":
            raise StorageError("STORAGE_NO_BUCKET")
        if res.status_code in (401, 403):
            raise StorageError("STORAGE_AUTH")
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
        signed = res.json().get("signedURL")
        if not isinstance(signed, str):
            raise StorageError("STORAGE_BAD_RESPONSE")
        return f"{self._http.base_url}/storage/v1{signed}"


def _safe_json_code(res: httpx.Response) -> str | None:
    try:
        return _error_code(res.json())
    except ValueError:
        return None
