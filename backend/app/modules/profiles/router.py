"""Profile routes (T128): `GET/PATCH/DELETE /profile` (getProfile, updateProfile,
requestAccountDeletion) and `PUT/DELETE /profile/avatar` (putAvatar, deleteAvatar)."""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from contextlib import AbstractAsyncContextManager
from typing import Annotated

from fastapi import APIRouter, File, Request, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.api.deps import EngineDep, SettingsDep, user_tx_scope
from app.core.config import Settings
from app.core.db import user_transaction
from app.core.security import (
    LIMIT_ACCOUNT_DELETION,
    LIMIT_READS,
    LIMIT_UPLOADS,
    LIMIT_WRITES,
    CurrentUser,
    CurrentUserDep,
    PendingDeletionCache,
    limiter,
)
from app.modules.attachments.filetypes import AVATAR_TYPES, check_file
from app.modules.profiles import repo, service
from app.modules.profiles.schemas import (
    AccountDeletionRequest,
    DeletionScheduled,
    Profile,
    ProfileUpdate,
)
from app.modules.profiles.service import OpenTx, StorageForUser

router = APIRouter(prefix="/profile", tags=["profile"])

_UNAUTHORIZED: dict[int | str, dict[str, str]] = {401: {"description": "Not signed in"}}


def _storage_for_user(request: Request) -> StorageForUser:
    factory: StorageForUser = request.app.state.storage_for_user
    return factory


def _open_tx(engine: AsyncEngine, user: CurrentUser, settings: Settings) -> OpenTx:
    def open_tx() -> AbstractAsyncContextManager[AsyncConnection]:
        return user_tx_scope(engine, user, settings)

    return open_tx


def make_deletion_lookup(
    engine: AsyncEngine, settings: Settings
) -> Callable[[uuid.UUID], Awaitable[bool]]:
    """For `PendingDeletionCache`: has this user requested account deletion? Reads the user's
    own request row as that user (RLS), so every API instance sees requests made elsewhere."""

    async def lookup(user_id: uuid.UUID) -> bool:
        claims = {"sub": str(user_id), "role": "authenticated", "aud": "authenticated"}
        async with user_transaction(engine, claims, settings.db_statement_timeout) as conn:
            return await repo.deletion_requested(conn, user_id)

    return lookup


@router.get("", operation_id="getProfile", response_model=Profile, responses=_UNAUTHORIZED)
@limiter.limit(LIMIT_READS)
async def get_profile(
    request: Request, user: CurrentUserDep, engine: EngineDep, settings: SettingsDep
) -> Profile:
    return await service.get_profile(
        _open_tx(engine, user, settings), _storage_for_user(request), user
    )


@router.patch(
    "",
    operation_id="updateProfile",
    response_model=Profile,
    responses=_UNAUTHORIZED | {422: {"description": "Invalid display name"}},
)
@limiter.limit(LIMIT_WRITES)
async def update_profile(
    request: Request,
    body: ProfileUpdate,
    user: CurrentUserDep,
    engine: EngineDep,
    settings: SettingsDep,
) -> Profile:
    return await service.update_display_name(
        _open_tx(engine, user, settings), _storage_for_user(request), user, body.display_name
    )


@router.delete(
    "",
    tags=["account"],
    operation_id="requestAccountDeletion",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=DeletionScheduled,
    responses=_UNAUTHORIZED
    | {
        422: {"description": "Confirmation missing or wrong"},
        429: {"description": "Too many requests"},
    },
)
@limiter.limit(LIMIT_ACCOUNT_DELETION)
async def request_account_deletion(
    request: Request,
    body: AccountDeletionRequest,
    user: CurrentUserDep,
    engine: EngineDep,
    settings: SettingsDep,
) -> DeletionScheduled:
    async with user_tx_scope(engine, user, settings) as conn:
        requested_at = await service.request_deletion(conn, user.id)
    # Only after the commit: a mark never expires, so it must never be set for a request that
    # was not stored.
    deletions: PendingDeletionCache = request.app.state.pending_deletions
    deletions.mark_pending(user.id)
    return DeletionScheduled(status="requested", requested_at=requested_at)


@router.put(
    "/avatar",
    operation_id="putAvatar",
    response_model=Profile,
    responses=_UNAUTHORIZED
    | {
        413: {"description": "Image too large"},
        415: {"description": "Not a JPEG, PNG or WebP image"},
        429: {"description": "Too many uploads"},
    },
)
@limiter.limit(LIMIT_UPLOADS)
async def put_avatar(
    request: Request,
    file: Annotated[UploadFile, File()],
    user: CurrentUserDep,
    engine: EngineDep,
    settings: SettingsDep,
) -> Profile:
    # One byte past the limit is enough to know it is too large.
    data = await file.read(settings.avatar_max_bytes + 1)
    checked = check_file(
        data,
        file.filename or "",
        file.content_type,
        max_bytes=settings.avatar_max_bytes,
        allowed=AVATAR_TYPES,
    )
    return await service.put_avatar(
        _open_tx(engine, user, settings), _storage_for_user(request), user, checked
    )


@router.delete(
    "/avatar", operation_id="deleteAvatar", response_model=Profile, responses=_UNAUTHORIZED
)
@limiter.limit(LIMIT_WRITES)
async def delete_avatar(
    request: Request, user: CurrentUserDep, engine: EngineDep, settings: SettingsDep
) -> Profile:
    return await service.remove_avatar(
        _open_tx(engine, user, settings), _storage_for_user(request), user
    )
