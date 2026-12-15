"""Attachment use cases (T117; research R9; FR-ATTACH-01..06; database-spec §7).

Upload runs in two steps that cannot share one transaction (Postgres and Storage are separate):

1. a short user transaction inserts the **staged** row and commits, because the Storage insert
   policy only accepts an object whose staged row it can see;
2. the bytes go to Storage **as the user** (publishable key + the user's token), so the bucket
   policies apply on top of the API's own checks.

If step 2 fails, the row is deleted again, which queues its exact path for cleanup (in case
Storage kept the object although the answer was lost). If that delete fails too, the row stays
staged and the expiry job removes it within 24 h. Nothing leaks either way.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from sqlalchemy import Row
from sqlalchemy.ext.asyncio import AsyncConnection

from app.core.exceptions import (
    AttachmentNotPending,
    NotFound,
    PayloadTooLarge,
    RateLimited,
    ServiceUnavailable,
    UnsupportedMediaType,
)
from app.core.logging import get_logger
from app.integrations.supabase.storage import StorageClient, StorageError
from app.modules.attachments import repo
from app.modules.attachments.filetypes import IMAGE_TYPES, CheckedFile
from app.modules.attachments.schemas import DownloadUrl
from app.modules.notes.schemas import Attachment

BUCKET = "note-attachments"
SIGNED_URL_SECONDS = 60
# Storage's 429 carries no usable wait time; a short pause is enough (US5 review).
STORAGE_RETRY_AFTER_SECONDS = 10

log = get_logger("mynotes.attachments")

OpenTx = Callable[[], AbstractAsyncContextManager[AsyncConnection]]
StorageForUser = Callable[[str], StorageClient]
Disposition = Literal["inline", "attachment"]


def to_schema(row: Row[Any]) -> Attachment:
    return Attachment(
        id=row.id,
        original_filename=row.original_filename,
        content_type=row.content_type,
        size_bytes=row.size_bytes,
        status=row.status,
        is_image=row.content_type in IMAGE_TYPES,
        created_at=row.created_at,
    )


async def upload(
    open_tx: OpenTx,
    storage_for_user: StorageForUser,
    user_id: uuid.UUID,
    access_token: str,
    file: CheckedFile,
) -> Attachment:
    attachment_id = uuid.uuid4()
    new = repo.NewAttachment(
        id=attachment_id,
        object_path=f"{user_id}/{attachment_id}/{file.storage_name}",
        original_filename=file.display_name,
        content_type=file.content_type,
        size_bytes=len(file.data),
    )
    async with open_tx() as conn:
        row = await repo.insert_staged(conn, user_id, new)

    try:
        async with storage_for_user(access_token) as storage:
            await storage.upload_object(BUCKET, new.object_path, file.data, file.content_type)
    except StorageError as exc:
        log.warning("attachment_upload_failed", code=exc.code)
        await _undo_staged(open_tx, user_id, attachment_id)
        # The bucket repeats the API's own limits, so these mean the two disagree: still the
        # file's fault as far as the user can tell.
        if exc.code == "STORAGE_TOO_LARGE":
            raise PayloadTooLarge() from None
        if exc.code == "STORAGE_TYPE":
            raise UnsupportedMediaType() from None
        if exc.code == "STORAGE_RATE_LIMITED":
            raise RateLimited(STORAGE_RETRY_AFTER_SECONDS) from None
        raise ServiceUnavailable() from None
    except BaseException:
        await _undo_staged(open_tx, user_id, attachment_id)
        raise
    return to_schema(row)


async def _undo_staged(open_tx: OpenTx, user_id: uuid.UUID, attachment_id: uuid.UUID) -> None:
    try:
        async with open_tx() as conn:
            await repo.delete_by_id(conn, user_id, attachment_id)
    except Exception:  # the expiry job removes it within 24 h anyway
        log.warning("attachment_undo_failed", alert=True)


async def discard(conn: AsyncConnection, user_id: uuid.UUID, attachment_id: uuid.UUID) -> None:
    outcome = await repo.discard_staged(conn, user_id, attachment_id)
    if outcome is None:
        raise NotFound()
    if outcome == "attached":
        raise AttachmentNotPending()


async def get_row(conn: AsyncConnection, user_id: uuid.UUID, attachment_id: uuid.UUID) -> Row[Any]:
    row = await repo.get(conn, user_id, attachment_id)
    if row is None:
        raise NotFound()
    return row


async def download_url(
    storage_for_user: StorageForUser,
    access_token: str,
    row: Row[Any],
    disposition: Disposition,
) -> DownloadUrl:
    """A 60 s signed URL for an attachment the caller owns (checked by `get_row`)."""
    download_as = row.original_filename if disposition == "attachment" else None
    try:
        async with storage_for_user(access_token) as storage:
            url = await storage.create_signed_url(
                BUCKET, row.object_path, SIGNED_URL_SECONDS, download_as=download_as
            )
    except StorageError as exc:
        if exc.code == "STORAGE_NOT_FOUND":
            # The row exists but its object does not (upload lost); same answer as no row.
            log.warning("attachment_object_missing", alert=True)
            raise NotFound() from None
        log.warning("attachment_sign_failed", code=exc.code)
        if exc.code == "STORAGE_RATE_LIMITED":
            raise RateLimited(STORAGE_RETRY_AFTER_SECONDS) from None
        raise ServiceUnavailable() from None
    return DownloadUrl(
        url=url, expires_at=datetime.now(UTC) + timedelta(seconds=SIGNED_URL_SECONDS)
    )
