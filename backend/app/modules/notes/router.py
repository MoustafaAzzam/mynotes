"""Notes routes (T071): `POST/GET /notes`, `GET/PATCH /notes/{note_id}` (contracts `createNote`,
`listNotes`, `getNote`, `saveNote`); `DELETE /notes/{note_id}` (`deleteNote`, T101).
"""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Header, Query, Request, Response, status

from app.api.deps import UserTx
from app.core.security import LIMIT_READS, LIMIT_WRITES, CurrentUserDep, limiter
from app.modules.notes import service
from app.modules.notes.cursor import Order, Sort
from app.modules.notes.schemas import Note, NoteCreate, NotePage, NoteSave

router = APIRouter(prefix="/notes", tags=["notes"])

_ERRORS: dict[int | str, dict[str, str]] = {
    401: {"description": "Not signed in"},
    404: {"description": "Not found (or not yours)"},
    422: {"description": "Invalid request"},
}


@router.get("", operation_id="listNotes", response_model=NotePage, responses=_ERRORS)
@limiter.limit(LIMIT_READS)
async def list_notes(
    request: Request,
    user: CurrentUserDep,
    tx: UserTx,
    q: Annotated[str | None, Query(max_length=200)] = None,
    tag_id: uuid.UUID | None = None,
    sort: Sort = "updated_at",
    order: Order = "desc",
    limit: Annotated[int, Query(ge=1, le=100)] = 30,
    cursor: Annotated[str | None, Query(max_length=512)] = None,
) -> NotePage:
    return await service.list_notes(
        tx, user.id, sort=sort, order=order, limit=limit, q=q, tag_id=tag_id, cursor=cursor
    )


@router.post(
    "",
    operation_id="createNote",
    status_code=status.HTTP_201_CREATED,
    response_model=Note,
    responses=_ERRORS | {413: {"description": "Too large"}, 429: {"description": "Too many"}},
)
@limiter.limit(LIMIT_WRITES)
async def create_note(
    request: Request, response: Response, body: NoteCreate, user: CurrentUserDep, tx: UserTx
) -> Note:
    note = await service.create_note(tx, user.id, body)
    response.headers["ETag"] = service.etag(note.version)
    response.headers["Location"] = f"{request.url.path.rstrip('/')}/{note.id}"
    return note


@router.get("/{note_id}", operation_id="getNote", response_model=Note, responses=_ERRORS)
@limiter.limit(LIMIT_READS)
async def get_note(
    request: Request, response: Response, note_id: uuid.UUID, user: CurrentUserDep, tx: UserTx
) -> Note:
    note = await service.get_note(tx, user.id, note_id)
    response.headers["ETag"] = service.etag(note.version)
    return note


@router.patch(
    "/{note_id}",
    operation_id="saveNote",
    response_model=Note,
    responses=_ERRORS
    | {
        409: {"description": "Version conflict"},
        413: {"description": "Too large"},
        428: {"description": "If-Match required"},
        429: {"description": "Too many"},
    },
)
@limiter.limit(LIMIT_WRITES)
async def save_note(
    request: Request,
    response: Response,
    note_id: uuid.UUID,
    body: NoteSave,
    user: CurrentUserDep,
    tx: UserTx,
    if_match: Annotated[str | None, Header()] = None,
) -> Note:
    note = await service.save_note(tx, user.id, note_id, if_match, body)
    response.headers["ETag"] = service.etag(note.version)
    return note


@router.delete(
    "/{note_id}",
    operation_id="deleteNote",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    responses=_ERRORS | {429: {"description": "Too many"}},
)
@limiter.limit(LIMIT_WRITES)
async def delete_note(
    request: Request, note_id: uuid.UUID, user: CurrentUserDep, tx: UserTx
) -> Response:
    await service.delete_note(tx, user.id, note_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
