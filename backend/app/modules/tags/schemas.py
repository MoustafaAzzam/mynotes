"""Tag schemas (T088; contracts `Tag`, `TagWrite`; data-model `tags.name`)."""

from __future__ import annotations

import re
import unicodedata
import uuid
from datetime import datetime
from typing import Annotated

from pydantic import AfterValidator, BaseModel, ConfigDict, Field
from pydantic_core import PydanticCustomError

NAME_MAX = 50
TAGS_PER_USER_MAX = 500

_INVISIBLE = dict.fromkeys(map(ord, "\u200b\u200c\u200d\u2060\ufeff"))
_SPACES = re.compile(r"\s+")


def normalize_name(value: str) -> str:
    """NFC, trimmed, inner whitespace collapsed to one space; 1-50 visible characters."""
    name = _SPACES.sub(" ", unicodedata.normalize("NFC", value)).strip()
    if not name.translate(_INVISIBLE).strip():
        raise PydanticCustomError("name_blank", "Give the tag a name.")
    if len(name) > NAME_MAX:
        raise PydanticCustomError(
            "name_too_long", "A tag name can be at most {max} characters.", {"max": NAME_MAX}
        )
    return name


class TagWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # The raw length cap is generous so spaces that collapse away don't fail the request; the
    # normalized name is what has to fit in 50 characters.
    name: Annotated[str, Field(max_length=200), AfterValidator(normalize_name)]


class Tag(BaseModel):
    id: uuid.UUID
    name: str
    note_count: int
    created_at: datetime


class TagList(BaseModel):
    items: list[Tag]
