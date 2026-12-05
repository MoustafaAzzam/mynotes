"""Opaque keyset cursors for the notes list (T090; research R12).

A cursor records where the previous page ended: the pinned group it was in, the sort value and
the id of its last note, plus the sort and order it was made for. It is base64url JSON, opaque
to clients. It is not a secret: it holds only values from the user's own notes, and every page
query still filters on the caller's `user_id`.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

from app.core.exceptions import ValidationAppError

Sort = Literal["updated_at", "created_at", "title"]
Order = Literal["asc", "desc"]

_VERSION = 2  # 2: the filter fingerprint `f` (US3 review); version-1 cursors are 422


def filter_key(q: str, tag_id: uuid.UUID | None) -> str:
    """A short fingerprint of the search and tag filter a cursor belongs to."""
    raw = f"{q}\x00{tag_id or ''}".encode()
    return hashlib.sha256(raw).hexdigest()[:16]


@dataclass(frozen=True)
class Cursor:
    filter: str
    sort: Sort
    order: Order
    pinned: bool
    key: datetime | str
    id: uuid.UUID


def encode(cursor: Cursor) -> str:
    key = cursor.key.isoformat() if isinstance(cursor.key, datetime) else cursor.key
    payload = {
        "v": _VERSION,
        "f": cursor.filter,
        "s": cursor.sort,
        "o": cursor.order,
        "p": cursor.pinned,
        "k": key,
        "i": str(cursor.id),
    }
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode()
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _invalid() -> ValidationAppError:
    return ValidationAppError(
        [{"field": "cursor", "message": "The page cursor is invalid. Reload the list."}]
    )


def decode(value: str, sort: Sort, order: Order, filter: str) -> Cursor:
    """The cursor, or 422 when it is malformed or was made for another sort, order, search or
    tag filter (continuing from a position under another filter would skip results)."""
    try:
        padded = value + "=" * (-len(value) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")))
        if not isinstance(payload, dict) or payload.get("v") != _VERSION:
            raise _invalid()
        if payload["s"] != sort or payload["o"] != order or payload["f"] != filter:
            raise _invalid()
        pinned = payload["p"]
        raw_key = payload["k"]
        if not isinstance(pinned, bool) or not isinstance(raw_key, str):
            raise _invalid()
        key: datetime | str = raw_key if sort == "title" else datetime.fromisoformat(raw_key)
        if isinstance(key, datetime) and key.tzinfo is None:
            raise _invalid()
        return Cursor(
            filter=filter,
            sort=sort,
            order=order,
            pinned=pinned,
            key=key,
            id=uuid.UUID(payload["i"]),
        )
    except ValidationAppError:
        raise
    except (ValueError, KeyError, TypeError, UnicodeError, binascii.Error):
        raise _invalid() from None
