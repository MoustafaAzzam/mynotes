"""Tag routes (T088): `GET/POST /tags`, `PATCH/DELETE /tags/{tag_id}` (contracts `listTags`,
`createTag`, `renameTag`, `deleteTag`).
"""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Request, Response, status

from app.api.deps import UserTx
from app.core.security import LIMIT_READS, LIMIT_WRITES, CurrentUserDep, limiter
from app.modules.tags import service
from app.modules.tags.schemas import Tag, TagList, TagWrite

router = APIRouter(prefix="/tags", tags=["tags"])

_ERRORS: dict[int | str, dict[str, str]] = {
    401: {"description": "Not signed in"},
    422: {"description": "Invalid request"},
}
_NOT_FOUND: dict[int | str, dict[str, str]] = {404: {"description": "Not found (or not yours)"}}
_DUPLICATE: dict[int | str, dict[str, str]] = {409: {"description": "Name already used"}}


@router.get("", operation_id="listTags", response_model=TagList, responses=_ERRORS)
@limiter.limit(LIMIT_READS)
async def list_tags(request: Request, user: CurrentUserDep, tx: UserTx) -> TagList:
    return await service.list_tags(tx, user.id)


@router.post(
    "",
    operation_id="createTag",
    status_code=status.HTTP_201_CREATED,
    response_model=Tag,
    responses=_ERRORS | _DUPLICATE,
)
@limiter.limit(LIMIT_WRITES)
async def create_tag(request: Request, body: TagWrite, user: CurrentUserDep, tx: UserTx) -> Tag:
    return await service.create_tag(tx, user.id, body)


@router.patch(
    "/{tag_id}",
    operation_id="renameTag",
    response_model=Tag,
    responses=_ERRORS | _NOT_FOUND | _DUPLICATE,
)
@limiter.limit(LIMIT_WRITES)
async def rename_tag(
    request: Request, tag_id: uuid.UUID, body: TagWrite, user: CurrentUserDep, tx: UserTx
) -> Tag:
    return await service.rename_tag(tx, user.id, tag_id, body)


@router.delete(
    "/{tag_id}",
    operation_id="deleteTag",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    responses=_ERRORS | _NOT_FOUND,
)
@limiter.limit(LIMIT_WRITES)
async def delete_tag(
    request: Request, tag_id: uuid.UUID, user: CurrentUserDep, tx: UserTx
) -> Response:
    await service.delete_tag(tx, user.id, tag_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
