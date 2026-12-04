"""Notes request/response schemas (T068; contracts `NoteCreate`, `NoteSave`, `Note`,
`NoteSummary`, `NotePage`; data-model "Validation rules").

Request validation that can be reported per field happens here, so a blank title and a blank
body are reported together (FR-NOTE-06). The 1 MB size cap is enforced by the service, because
it answers 413 rather than 422.
"""

from __future__ import annotations

import unicodedata
import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StrictBool
from pydantic_core import PydanticCustomError

from app.core.richtext import ContentTooLarge, RichTextError, is_blank, validate_doc

TITLE_MAX = 200
TAGS_MAX = 50
ATTACHMENTS_MAX = 20
SNIPPET_MAX = 200

NoteColor = Literal["red", "orange", "yellow", "green", "teal", "blue", "purple", "pink"] | None

_INVISIBLE = dict.fromkeys(map(ord, "\u200b\u200c\u200d\u2060\ufeff"))


def normalize_title(value: str) -> str:
    """NFC-normalize and trim; 1-200 characters of visible text (data-model `notes.title`)."""
    title = unicodedata.normalize("NFC", value).strip()
    if not title.translate(_INVISIBLE).strip():
        raise PydanticCustomError("title_blank", "Give the note a title.")
    if len(title) > TITLE_MAX:
        raise PydanticCustomError(
            "title_too_long", "The title can be at most {max} characters.", {"max": TITLE_MAX}
        )
    return title


def check_content(value: dict[str, Any]) -> dict[str, Any]:
    try:
        validate_doc(value)
    except ContentTooLarge:
        return value  # the service answers 413 PAYLOAD_TOO_LARGE
    except RichTextError as exc:
        raise PydanticCustomError("content_invalid", str(exc)) from None
    if is_blank(value):
        raise PydanticCustomError("content_blank", "Write something in the note before saving.")
    return value


def _unique(values: list[uuid.UUID]) -> list[uuid.UUID]:
    if len(set(values)) != len(values):
        raise PydanticCustomError("not_unique", "Each id may appear only once.")
    return values


Title = Annotated[str, AfterValidator(normalize_title)]
Content = Annotated[dict[str, Any], AfterValidator(check_content)]
TagIds = Annotated[list[uuid.UUID], Field(max_length=TAGS_MAX), AfterValidator(_unique)]
AttachmentIds = Annotated[
    list[uuid.UUID], Field(max_length=ATTACHMENTS_MAX), AfterValidator(_unique)
]


class NoteCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Title
    content: Content
    is_pinned: StrictBool = False
    color: NoteColor = None
    tag_ids: TagIds = Field(default_factory=list)
    attachment_ids: AttachmentIds = Field(default_factory=list)


class NoteSave(BaseModel):
    """The whole draft; every field is required (contract `NoteSave`)."""

    model_config = ConfigDict(extra="forbid")

    title: Title
    content: Content
    is_pinned: StrictBool
    color: NoteColor
    tag_ids: TagIds
    attachment_ids: AttachmentIds


class TagRef(BaseModel):
    id: uuid.UUID
    name: str


class Attachment(BaseModel):
    id: uuid.UUID
    original_filename: str
    content_type: str
    size_bytes: int
    status: Literal["staged", "attached"]
    is_image: bool = False
    created_at: datetime


class NoteSummary(BaseModel):
    id: uuid.UUID
    title: str
    snippet: str = Field(max_length=SNIPPET_MAX)
    is_pinned: bool
    color: NoteColor
    tags: list[TagRef]
    attachment_count: int
    version: int
    created_at: datetime
    updated_at: datetime


class Note(NoteSummary):
    content: dict[str, Any]
    attachments: list[Attachment]


class NotePage(BaseModel):
    items: list[NoteSummary]
    next_cursor: str | None
