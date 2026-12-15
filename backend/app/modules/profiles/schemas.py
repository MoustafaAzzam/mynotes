"""Profile request/response schemas (T128; contracts `Profile`, `ProfileUpdate`,
`requestAccountDeletion`; data-model "app.profiles", "Validation rules")."""

from __future__ import annotations

import unicodedata
import uuid
from datetime import datetime
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field
from pydantic_core import PydanticCustomError

DISPLAY_NAME_MAX = 80

_INVISIBLE = dict.fromkeys(map(ord, "​‌‍⁠﻿"))
# Controls, surrogates and line/paragraph separators: never part of a name, and some of them
# (NUL, lone surrogates) cannot even be stored.
_FORBIDDEN_CATEGORIES = frozenset({"Cc", "Cs", "Zl", "Zp"})


def normalize_display_name(value: str | None) -> str | None:
    """NFC-normalize and trim; 1-80 characters of visible text, or null (no name)."""
    if value is None:
        return None
    name = unicodedata.normalize("NFC", value).strip()
    if any(unicodedata.category(ch) in _FORBIDDEN_CATEGORIES for ch in name):
        raise PydanticCustomError("display_name_invalid", "The name contains invalid characters.")
    if not name.translate(_INVISIBLE).strip():
        raise PydanticCustomError("display_name_blank", "Enter a name, or remove it.")
    if len(name) > DISPLAY_NAME_MAX:
        raise PydanticCustomError(
            "display_name_too_long",
            "The name can be at most {max} characters.",
            {"max": DISPLAY_NAME_MAX},
        )
    return name


DisplayName = Annotated[str | None, AfterValidator(normalize_display_name)]


class ProfileUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    display_name: DisplayName


class Profile(BaseModel):
    id: uuid.UUID
    # From the verified token, never stored by the app (FR-PROFILE-04).
    email: str = Field(json_schema_extra={"format": "email"})
    display_name: str | None = Field(max_length=DISPLAY_NAME_MAX)
    # A 60 s signed URL, or null. A plain string: the signed token must stay byte-exact.
    avatar_url: str | None = Field(json_schema_extra={"format": "uri"})
    created_at: datetime


class AccountDeletionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    confirm: Literal["DELETE"]


class DeletionScheduled(BaseModel):
    status: Literal["requested"]
    requested_at: datetime
