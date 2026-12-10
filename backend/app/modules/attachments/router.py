"""Attachment routes (T117): `POST /attachments` (uploadAttachment), `DELETE /attachments/{id}`
(discardPendingAttachment), `GET /attachments/{id}/download` (getAttachmentDownloadUrl).
"""

from __future__ import annotations

import uuid
from contextlib import AbstractAsyncContextManager
from typing import Annotated

from fastapi import APIRouter, File, Query, Request, Response, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncConnection

from app.api.deps import EngineDep, SettingsDep, UserTx, user_tx_scope
from app.core.security import (
    LIMIT_READS,
    LIMIT_UPLOADS,
    LIMIT_WRITES,
    CurrentUserDep,
    limiter,
)
from app.modules.attachments import service
from app.modules.attachments.filetypes import check_file
from app.modules.attachments.schemas import Attachment, DownloadUrl
from app.modules.attachments.service import Disposition, StorageForUser

router = APIRouter(prefix="/attachments", tags=["attachments"])

_ERRORS: dict[int | str, dict[str, str]] = {
    401: {"description": "Not signed in"},
    404: {"description": "Not found (or not yours)"},
}


def _storage_for_user(request: Request) -> StorageForUser:
    factory: StorageForUser = request.app.state.storage_for_user
    return factory


@router.post(
    "",
    operation_id="uploadAttachment",
    status_code=status.HTTP_201_CREATED,
    response_model=Attachment,
    responses={
        401: {"description": "Not signed in"},
        413: {"description": "File too large"},
        415: {"description": "File type not allowed"},
        429: {"description": "Too many uploads"},
    },
)
@limiter.limit(LIMIT_UPLOADS)
async def upload_attachment(
    request: Request,
    file: Annotated[UploadFile, File()],
    user: CurrentUserDep,
    engine: EngineDep,
    settings: SettingsDep,
) -> Attachment:
    # One byte past the limit is enough to know it is too large.
    data = await file.read(settings.attach_max_bytes + 1)
    checked = check_file(
        data, file.filename or "", file.content_type, max_bytes=settings.attach_max_bytes
    )

    def open_tx() -> AbstractAsyncContextManager[AsyncConnection]:
        return user_tx_scope(engine, user, settings)

    return await service.upload(
        open_tx, _storage_for_user(request), user.id, user.access_token, checked
    )


@router.delete(
    "/{attachment_id}",
    operation_id="discardPendingAttachment",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    responses=_ERRORS | {409: {"description": "Already attached to a saved note"}},
)
@limiter.limit(LIMIT_WRITES)
async def discard_attachment(
    request: Request, attachment_id: uuid.UUID, user: CurrentUserDep, tx: UserTx
) -> Response:
    await service.discard(tx, user.id, attachment_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/{attachment_id}/download",
    operation_id="getAttachmentDownloadUrl",
    response_model=DownloadUrl,
    responses=_ERRORS,
)
@limiter.limit(LIMIT_READS)
async def get_download_url(
    request: Request,
    attachment_id: uuid.UUID,
    user: CurrentUserDep,
    engine: EngineDep,
    settings: SettingsDep,
    disposition: Annotated[Disposition, Query()] = "attachment",
) -> DownloadUrl:
    # Ownership check in a short transaction, then Storage: no connection held meanwhile.
    async with user_tx_scope(engine, user, settings) as conn:
        row = await service.get_row(conn, user.id, attachment_id)
    return await service.download_url(
        _storage_for_user(request), user.access_token, row, disposition
    )
