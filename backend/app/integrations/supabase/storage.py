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
LIST_PAGE_SIZE = 1000
MAX_LIST_DEPTH = 8  # app paths are two levels deep under the user's folder
DELETE_BATCH_SIZE = 1000  # Storage's limit per bulk delete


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


def _is_auth_failure(res: httpx.Response) -> bool:
    """Storage usually answers HTTP 400 and puts the real status in the body, e.g. a bad key:
    `{"statusCode": "403", "error": "Unauthorized", "code": "AccessDenied"}` (local Storage)."""
    if res.status_code in (401, 403):
        return True
    body = _json_body(res)
    if body is None:
        return False
    return body.get("code") == "AccessDenied" or str(body.get("statusCode")) in ("401", "403")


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
        # Kept as given: httpx adds a trailing slash to a base URL with a path (signed URLs).
        self._base_url = base_url.rstrip("/")
        self._http = httpx.AsyncClient(
            base_url=self._base_url,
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

    async def _idempotent(self, method: str, url: str, **kwargs: Any) -> httpx.Response:
        """Send with bounded retries; only for calls that are safe to repeat."""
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
                    return res
            if attempt == MAX_ATTEMPTS:
                raise StorageError(code)
            await self._sleep(0.2 * 2 ** (attempt - 1) * (1 + random.random()))  # noqa: S311 (jitter, not security)
        raise AssertionError("unreachable")  # pragma: no cover

    async def delete_object(self, bucket: str, path: str) -> None:
        """Make sure exactly this object no longer exists: deleted now, or already missing.

        Which of the two it was is deliberately not reported: after a retry it cannot be known
        (an earlier attempt may have deleted it and only its answer was lost; US4 review).
        """
        res = await self._idempotent("DELETE", _object_url_path(bucket, path))
        if res.is_success or _is_missing_object(res):
            return
        if _error_code(res) == "NoSuchBucket":
            raise StorageError("STORAGE_NO_BUCKET")
        if _is_auth_failure(res):
            raise StorageError("STORAGE_AUTH")
        if res.status_code == 404:
            raise StorageError("STORAGE_UNEXPECTED_404")  # not Storage's own answer
        raise StorageError("STORAGE_4XX")

    async def list_objects(self, bucket: str, prefix: str) -> list[str]:
        """Every object path under `prefix` (a folder ending in `/`), at any depth up to
        `MAX_LIST_DEPTH` (service calls: account deletion, R11).

        Storage lists one folder level per call: folders come back without an `id`. Raises
        `STORAGE_LIST_TOO_DEEP` rather than silently missing objects below the limit.
        """
        if not prefix.endswith("/"):
            raise ValueError("prefix must be a folder ending in '/'")
        found: list[str] = []
        folders = [(prefix, 0)]
        while folders:
            folder, depth = folders.pop()
            offset = 0
            while True:
                res = await self._idempotent(
                    "POST",
                    f"/storage/v1/object/list/{quote(bucket, safe='')}",
                    json={
                        "prefix": folder,
                        "limit": LIST_PAGE_SIZE,
                        "offset": offset,
                        "sortBy": {"column": "name", "order": "asc"},
                    },
                )
                entries = self._list_entries(res)
                for entry in entries:
                    name = entry.get("name")
                    if not isinstance(name, str) or not name:
                        raise StorageError("STORAGE_BAD_RESPONSE")
                    if entry.get("id") is None:  # a folder
                        if depth + 1 >= MAX_LIST_DEPTH:
                            raise StorageError("STORAGE_LIST_TOO_DEEP")
                        folders.append((f"{folder}{name}/", depth + 1))
                    else:
                        found.append(f"{folder}{name}")
                if len(entries) < LIST_PAGE_SIZE:
                    break
                offset += LIST_PAGE_SIZE
        return found

    @staticmethod
    def _service_failure(res: httpx.Response) -> StorageError:
        """The code for a failed list or bulk delete (`_idempotent` already handled 429/5xx)."""
        if _error_code(res) == "NoSuchBucket":
            return StorageError("STORAGE_NO_BUCKET")
        if _is_auth_failure(res):
            return StorageError("STORAGE_AUTH")
        if str((_json_body(res) or {}).get("statusCode")) == "429":
            return StorageError("STORAGE_RATE_LIMITED")  # Storage's HTTP 400 form
        if res.status_code == 404:
            return StorageError("STORAGE_UNEXPECTED_404")  # not Storage: wrong base URL
        return StorageError("STORAGE_4XX")

    @classmethod
    def _list_entries(cls, res: httpx.Response) -> list[dict[str, Any]]:
        if not res.is_success:
            raise cls._service_failure(res)
        try:
            body = res.json()
        except ValueError:
            raise StorageError("STORAGE_BAD_RESPONSE") from None
        if not isinstance(body, list) or not all(isinstance(e, dict) for e in body):
            raise StorageError("STORAGE_BAD_RESPONSE")
        return body

    async def delete_objects(self, bucket: str, paths: list[str]) -> None:
        """Delete exactly these objects, in batches (service calls). Missing ones are ignored by
        Storage; the caller lists again afterwards to confirm nothing is left."""
        for start in range(0, len(paths), DELETE_BATCH_SIZE):
            batch = paths[start : start + DELETE_BATCH_SIZE]
            res = await self._idempotent(
                "DELETE", f"/storage/v1/object/{quote(bucket, safe='')}", json={"prefixes": batch}
            )
            if not res.is_success:
                raise self._service_failure(res)

    async def upload_object(self, bucket: str, path: str, data: bytes, content_type: str) -> None:
        """Store a new object (user calls; never overwrites: `x-upsert: false`).

        Sent once, not retried: if the answer is lost the object may exist, so a retry could
        only fail as a duplicate. The caller removes the staged row on any failure, and that
        queues the exact path for cleanup, so a half-known upload never stays behind.
        """
        try:
            res = await self._http.post(
                _object_url_path(bucket, path),
                content=data,
                headers={
                    "Content-Type": content_type,
                    "x-upsert": "false",
                    "Cache-Control": "private, max-age=0",
                },
            )
        except httpx.TimeoutException as exc:
            raise StorageError("STORAGE_TIMEOUT") from exc
        except httpx.TransportError as exc:
            raise StorageError("STORAGE_NETWORK") from exc
        if res.is_success:
            return
        status = str((_json_body(res) or {}).get("statusCode", res.status_code))
        if res.status_code == 429 or status == "429":
            raise StorageError("STORAGE_RATE_LIMITED")
        if res.status_code >= 500:
            raise StorageError("STORAGE_5XX")
        if _error_code(res) == "NoSuchBucket":
            raise StorageError("STORAGE_NO_BUCKET")
        if status == "413" or _error_code(res) == "EntityTooLarge":
            raise StorageError("STORAGE_TOO_LARGE")
        if status == "415" or _error_code(res) == "InvalidMimeType":
            raise StorageError("STORAGE_TYPE")
        if status == "409" or _error_code(res) in {"Duplicate", "ResourceAlreadyExists"}:
            raise StorageError("STORAGE_DUPLICATE")
        if _is_auth_failure(res):
            raise StorageError("STORAGE_AUTH")
        raise StorageError("STORAGE_4XX")

    async def create_signed_url(
        self, bucket: str, path: str, expires_in: int, *, download_as: str | None = None
    ) -> str:
        """A time-limited download URL for one object (user calls; R9). With `download_as`,
        Storage serves it as a download (`Content-Disposition: attachment`) under that name."""
        res = await self._idempotent(
            "POST",
            f"/storage/v1/object/sign/{quote(bucket, safe='')}/{quote(path, safe='/')}",
            json={"expiresIn": expires_in},
        )
        if _is_missing_object(res):
            raise StorageError("STORAGE_NOT_FOUND")
        if not res.is_success:
            if str((_json_body(res) or {}).get("statusCode")) == "429":
                raise StorageError("STORAGE_RATE_LIMITED")  # as upload_object (US5 review)
            raise StorageError("STORAGE_4XX")
        body = _json_body(res)
        signed = body.get("signedURL") if body else None
        if not isinstance(signed, str):
            raise StorageError("STORAGE_BAD_RESPONSE")
        url = f"{self._base_url}/storage/v1{signed}"
        if download_as is not None:
            url += ("&" if "?" in url else "?") + "download=" + quote(download_as, safe="")
        return url
