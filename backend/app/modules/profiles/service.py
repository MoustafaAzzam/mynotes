"""Profile use cases (T128; FR-PROFILE-01..06; research R9, R11; data-model "app.profiles").

Avatar upload, in three steps that cannot share one transaction (Postgres and Storage are
separate):

1. a short user transaction **reserves** the new object's path: it is queued for deletion an
   hour from now (`app.reserve_avatar_upload`), so it is removed even if the API dies later;
2. the bytes go to Storage **as the user** (publishable key + the user's token), so the bucket
   policies apply on top of the API's own checks;
3. a second user transaction points `avatar_path` at it. The trigger queues the old avatar at
   once; the cleanup worker skips the reservation because the object is now the current one.

If step 2 or 3 fails, the profile is unchanged and the reservation removes the new object (if
Storage kept it) within the hour.

Account deletion only records the request (and an audit event); the cron job does the rest.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from datetime import datetime
from typing import Any

from sqlalchemy import Row
from sqlalchemy.ext.asyncio import AsyncConnection

from app.core.exceptions import (
    PayloadTooLarge,
    RateLimited,
    ServiceUnavailable,
    UnsupportedMediaType,
)
from app.core.logging import get_logger
from app.core.security import CurrentUser
from app.integrations.supabase.storage import StorageClient, StorageError
from app.modules.attachments.filetypes import CheckedFile
from app.modules.profiles import repo
from app.modules.profiles.schemas import Profile

BUCKET = "profile-avatars"
SIGNED_URL_SECONDS = 60
STORAGE_RETRY_AFTER_SECONDS = 10  # as for attachments: Storage's 429 has no usable wait

log = get_logger("mynotes.profiles")

OpenTx = Callable[[], AbstractAsyncContextManager[AsyncConnection]]
StorageForUser = Callable[[str], StorageClient]


async def _still_current(open_tx: OpenTx, user: CurrentUser, path: str) -> bool:
    """Is `path` still the profile's avatar? False when that can't be read either."""
    try:
        async with open_tx() as conn:
            row = await repo.ensure_and_get(conn, user.id)
    except Exception:  # only decides whether to alert
        return False
    return bool(row.avatar_path == path)


async def _avatar_url(
    open_tx: OpenTx, storage_for_user: StorageForUser, user: CurrentUser, path: str | None
) -> str | None:
    """A 60 s signed URL for the caller's own avatar. On a Storage failure the profile is still
    shown, with the placeholder (null): the avatar is not worth failing the page for."""
    if path is None:
        return None
    try:
        async with storage_for_user(user.access_token) as storage:
            return await storage.create_signed_url(BUCKET, path, SIGNED_URL_SECONDS)
    except StorageError as exc:
        # A missing object is normal when a concurrent replace and the cleanup job removed the
        # old avatar after the path was read; it is an alert only if the profile still points
        # at it (the data is inconsistent; US6 review).
        missing = exc.code == "STORAGE_NOT_FOUND" and await _still_current(open_tx, user, path)
        log.warning("avatar_sign_failed", code=exc.code, alert=missing)
        return None


async def _to_schema(
    open_tx: OpenTx, storage_for_user: StorageForUser, user: CurrentUser, row: Row[Any]
) -> Profile:
    return Profile(
        id=row.id,
        email=user.email or "",
        display_name=row.display_name,
        avatar_url=await _avatar_url(open_tx, storage_for_user, user, row.avatar_path),
        created_at=row.created_at,
    )


async def get_profile(
    open_tx: OpenTx, storage_for_user: StorageForUser, user: CurrentUser
) -> Profile:
    async with open_tx() as conn:
        row = await repo.ensure_and_get(conn, user.id)
    return await _to_schema(open_tx, storage_for_user, user, row)


async def update_display_name(
    open_tx: OpenTx, storage_for_user: StorageForUser, user: CurrentUser, name: str | None
) -> Profile:
    async with open_tx() as conn:
        row = await repo.set_display_name(conn, user.id, name)
    return await _to_schema(open_tx, storage_for_user, user, row)


async def put_avatar(
    open_tx: OpenTx, storage_for_user: StorageForUser, user: CurrentUser, file: CheckedFile
) -> Profile:
    path = f"{user.id}/{uuid.uuid4()}/{file.storage_name}"
    async with open_tx() as conn:
        await repo.reserve_avatar_upload(conn, path)

    try:
        async with storage_for_user(user.access_token) as storage:
            await storage.upload_object(BUCKET, path, file.data, file.content_type)
    except StorageError as exc:
        log.warning("avatar_upload_failed", code=exc.code)
        # The bucket repeats the API's own limits, so these mean the two disagree.
        if exc.code == "STORAGE_TOO_LARGE":
            raise PayloadTooLarge() from None
        if exc.code == "STORAGE_TYPE":
            raise UnsupportedMediaType() from None
        if exc.code == "STORAGE_RATE_LIMITED":
            raise RateLimited(STORAGE_RETRY_AFTER_SECONDS) from None
        raise ServiceUnavailable() from None

    async with open_tx() as conn:
        row = await repo.set_avatar_path(conn, user.id, path)
    return await _to_schema(open_tx, storage_for_user, user, row)


async def remove_avatar(
    open_tx: OpenTx, storage_for_user: StorageForUser, user: CurrentUser
) -> Profile:
    async with open_tx() as conn:
        row = await repo.set_avatar_path(conn, user.id, None)
    return await _to_schema(open_tx, storage_for_user, user, row)


async def request_deletion(conn: AsyncConnection, user_id: uuid.UUID) -> datetime:
    """Record the request (idempotent) and audit the first one."""
    requested_at, created = await repo.request_deletion(conn, user_id)
    if created:
        await repo.audit(conn, user_id, "account.deletion_requested", {})
    return requested_at
