"""Supabase Auth admin client for the account-deletion job (T129; research R11).

Only `DELETE /auth/v1/admin/users/{id}` is used, with the secret key, which only the cron job
holds (the web service refuses it). Deleting is idempotent: Auth's own "user not found" answer
counts as done. A bare 404 does not (a wrong base URL or a proxy answers that for every path,
and believing it would mark accounts deleted while the identity stays; same lesson as Storage,
US4 review).

Timeouts: connect 3 s, read 15 s. A failed call raises `AuthAdminError` with a short code; the
job records the code and retries with backoff, so this client sends each call once.
"""

from __future__ import annotations

import uuid
from typing import Any

import httpx

TIMEOUT = httpx.Timeout(15.0, connect=3.0)


class AuthAdminError(Exception):
    """An Auth admin call failed. `code` is short and stable (e.g. `AUTH_TIMEOUT`)."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def _body(res: httpx.Response) -> dict[str, Any]:
    try:
        body = res.json()
    except ValueError:
        return {}
    return body if isinstance(body, dict) else {}


class AuthAdminClient:
    def __init__(
        self,
        base_url: str,
        secret_key: str,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._http = httpx.AsyncClient(
            base_url=base_url.rstrip("/"),
            timeout=TIMEOUT,
            transport=transport,
            headers={"apikey": secret_key, "Authorization": f"Bearer {secret_key}"},
        )

    async def aclose(self) -> None:
        await self._http.aclose()

    async def __aenter__(self) -> AuthAdminClient:
        return self

    async def __aexit__(self, *_: object) -> None:
        await self.aclose()

    async def delete_user(self, user_id: uuid.UUID) -> None:
        """Make sure the auth user no longer exists (deleted now, or already gone)."""
        try:
            res = await self._http.delete(f"/auth/v1/admin/users/{user_id}")
        except httpx.TimeoutException as exc:
            raise AuthAdminError("AUTH_TIMEOUT") from exc
        except httpx.TransportError as exc:
            raise AuthAdminError("AUTH_NETWORK") from exc
        if res.is_success:
            return
        body = _body(res)
        if res.status_code == 404 and body.get("error_code") == "user_not_found":
            return
        if res.status_code == 429:
            raise AuthAdminError("AUTH_RATE_LIMITED")
        if res.status_code >= 500:
            raise AuthAdminError("AUTH_5XX")
        if res.status_code in (401, 403):
            raise AuthAdminError("AUTH_FORBIDDEN")
        if res.status_code == 404:
            raise AuthAdminError("AUTH_UNEXPECTED_404")
        raise AuthAdminError("AUTH_4XX")
