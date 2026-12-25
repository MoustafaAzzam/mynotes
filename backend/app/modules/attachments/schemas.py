"""Attachment response shapes (contract `Attachment`, `getAttachmentDownloadUrl`)."""

from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, Field

from app.modules.notes.schemas import Attachment

__all__ = ["Attachment", "DownloadUrl"]


class DownloadUrl(BaseModel):
    # A plain string: URL types re-normalise, and the signed token must stay byte-exact.
    url: str = Field(json_schema_extra={"format": "uri"})
    expires_at: datetime
