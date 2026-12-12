"""What a file really is, and safe names for it (T116; research R9; data-model "Storage").

An upload is accepted only when three things agree with the allow-list: the extension of its
name, the type the browser declared, and the type sniffed from its bytes. The sniffed type is
the one stored. Plain-text types have no magic bytes, so they must decode as UTF-8 and contain
no NUL; OOXML documents are ZIP files that must hold `[Content_Types].xml` and the main part of
their kind. SVG, executables and scripts are never allowed.

Names: the display name keeps any Unicode (e.g. Arabic) but loses path parts, control and
bidi-override characters, and is at most 255 bytes. The storage key uses an ASCII slug of it
instead (letters, digits, `-`, `_`, `.`, at most 100 characters); a name with no ASCII letters
or digits becomes `file.<ext>`.
"""

from __future__ import annotations

import codecs
import io
import re
import unicodedata
import zipfile
from dataclasses import dataclass

import filetype

from app.core.exceptions import PayloadTooLarge, UnsupportedMediaType

DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation"

# Extension → the one type a file with it must be.
EXTENSION_TYPES: dict[str, str] = {
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "png": "image/png",
    "gif": "image/gif",
    "webp": "image/webp",
    "pdf": "application/pdf",
    "txt": "text/plain",
    "md": "text/markdown",
    "markdown": "text/markdown",
    "csv": "text/csv",
    "docx": DOCX,
    "xlsx": XLSX,
    "pptx": PPTX,
}
ALLOWED_TYPES = frozenset(EXTENSION_TYPES.values())
IMAGE_TYPES = frozenset({"image/jpeg", "image/png", "image/gif", "image/webp"})
# Avatars (spec Assumptions; data-model "Validation rules"): no GIF, no documents.
AVATAR_TYPES = frozenset({"image/jpeg", "image/png", "image/webp"})
TEXT_TYPES = frozenset({"text/plain", "text/markdown", "text/csv"})
_OOXML_MAIN_PART = {
    DOCX: "word/document.xml",
    XLSX: "xl/workbook.xml",
    PPTX: "ppt/presentation.xml",
}

# What browsers actually declare for some types (Windows reports CSV as Excel; Markdown is
# often unknown). An empty or generic declaration is no claim at all.
_DECLARED_ALIASES: dict[str, frozenset[str]] = {
    "text/csv": frozenset({"text/csv", "application/vnd.ms-excel", "text/plain"}),
    "text/markdown": frozenset({"text/markdown", "text/x-markdown", "text/plain"}),
    "image/jpeg": frozenset({"image/jpeg", "image/pjpeg"}),
}
_NO_CLAIM = frozenset({"", "application/octet-stream"})
# What a text upload must not really be: another type we accept (an all-ASCII PDF is still a
# PDF), or a ZIP (OOXML). Any other `filetype` match is no evidence against text: many of its
# signatures are a few ASCII letters ("BM", "MZ", "ID3", "%!"...; US5 review rounds 1 and 3).
_NOT_TEXT = (ALLOWED_TYPES - TEXT_TYPES) | {"application/zip"}
# `filetype` calls anything starting "GIF" a GIF and "%PDF" a PDF. For text, only the full
# header counts, so "GIFs I like" stays text while an all-ASCII PDF is still refused (US5
# review round 5). Text starting with a full header ("GIF89a ...", "%PDF-...") is refused.
# The same rule holds for files named .gif or .pdf (review round 6). `filetype` skips a UTF-8
# BOM before "%PDF", so the header is looked for after one too.
_FULL_HEADER = {"image/gif": (b"GIF87a", b"GIF89a"), "application/pdf": (b"%PDF-",)}


def _has_full_header(data: bytes, mime: str, *, after_bom: bool = False) -> bool:
    """`after_bom`: for text, where a UTF-8 BOM may come first. A real GIF or PDF file must
    start with its header (review round 7)."""
    headers = _FULL_HEADER.get(mime)
    if after_bom:
        data = data.removeprefix(codecs.BOM_UTF8)
    return headers is None or data.startswith(headers)


MAX_NAME_BYTES = 255
MAX_SLUG_CHARS = 100
_SLUG_UNSAFE = re.compile(r"[^A-Za-z0-9._-]+")
# Bidi controls (e.g. RIGHT-TO-LEFT OVERRIDE, U+202E) can make "report<U+202E>gnp.exe" look like
# "reportexe.png"; they are removed from display names (listed by code point, not typed).
_BIDI_CONTROLS = frozenset(
    chr(c) for c in (*range(0x202A, 0x202F), *range(0x2066, 0x206A), 0x200E, 0x200F, 0x061C)
)


class FileTooLarge(PayloadTooLarge):
    pass


@dataclass(frozen=True)
class CheckedFile:
    data: bytes
    content_type: str  # sniffed
    display_name: str
    storage_name: str  # ASCII slug for the object key

    @property
    def is_image(self) -> bool:
        return self.content_type in IMAGE_TYPES


def extension_of(name: str) -> str:
    stem, dot, ext = name.rpartition(".")
    return ext.lower() if dot and stem else ""


def sanitize_filename(raw: str) -> str:
    """The display name: last path part only, NFC, no control/bidi characters, ≤ 255 bytes
    (the extension is kept when shortening). Never empty."""
    name = re.split(r"[/\\]", raw)[-1]
    name = unicodedata.normalize("NFC", name)
    name = "".join(
        ch
        for ch in name
        if ch not in _BIDI_CONTROLS
        # Controls, surrogates, private use, and line/paragraph separators (U+2028/9), which
        # the database's control-character check also refuses (US5 review).
        and unicodedata.category(ch) not in {"Cc", "Cs", "Co", "Zl", "Zp"}
    )
    name = name.strip().strip(".").strip()
    if not name:
        return "file"
    if len(name.encode("utf-8")) <= MAX_NAME_BYTES:
        return name
    ext = extension_of(name)
    suffix = f".{ext}" if ext and len(ext) <= 10 else ""
    stem = name[: len(name) - len(suffix)] if suffix else name
    budget = MAX_NAME_BYTES - len(suffix.encode("utf-8"))
    cut = stem.encode("utf-8")[:budget].decode("utf-8", errors="ignore").rstrip()
    return (cut or "file") + suffix


def storage_slug(display_name: str) -> str:
    """ASCII key for Storage: `report-q3.pdf`; `تقرير.pdf` → `file.pdf`."""
    ext = extension_of(display_name)
    stem = display_name[: -(len(ext) + 1)] if ext else display_name
    ascii_stem = unicodedata.normalize("NFKD", stem).encode("ascii", "ignore").decode("ascii")
    slug = _SLUG_UNSAFE.sub("-", ascii_stem).strip("-._")
    slug = re.sub(r"-{2,}", "-", slug)
    if not re.search(r"[A-Za-z0-9]", slug):
        slug = "file"
    ext_part = f".{_SLUG_UNSAFE.sub('', ext)}" if ext else ""
    return slug[: MAX_SLUG_CHARS - len(ext_part)].rstrip("-._") + ext_part


def _is_utf8_text(data: bytes) -> bool:
    if b"\x00" in data:
        return False
    try:
        data.decode("utf-8")
    except UnicodeDecodeError:
        return False
    return True


def _is_ooxml(data: bytes, kind: str) -> bool:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            names = set(archive.namelist())
    except (zipfile.BadZipFile, ValueError):
        return False
    return "[Content_Types].xml" in names and _OOXML_MAIN_PART[kind] in names


def sniff(data: bytes, expected: str) -> str | None:
    """The type the bytes really are, judged against what the extension says they should be;
    None when they don't match it."""
    if expected in TEXT_TYPES:
        # Valid UTF-8 without NUL, and not one of the other accepted types (`_NOT_TEXT`).
        # Real binaries of other kinds fail the UTF-8/NUL test.
        guessed = filetype.guess(data)
        binary = (
            guessed is not None
            and guessed.mime in _NOT_TEXT
            and _has_full_header(data, guessed.mime, after_bom=True)
        )
        return expected if not binary and _is_utf8_text(data) else None
    guessed = filetype.guess(data)
    if guessed is None:
        return None
    if expected in _OOXML_MAIN_PART:
        # filetype names OOXML kinds itself when it can, else reports a plain ZIP.
        zip_like = guessed.mime in {"application/zip", expected}
        return expected if zip_like and _is_ooxml(data, expected) else None
    # An animated PNG is a PNG (filetype reports it as image/apng; US5 review).
    mime = "image/png" if guessed.mime == "image/apng" else guessed.mime
    return expected if mime == expected and _has_full_header(data, mime) else None


def declared_matches(declared: str | None, content_type: str) -> bool:
    claim = (declared or "").split(";")[0].strip().lower()
    if claim in _NO_CLAIM:
        return True
    return claim in _DECLARED_ALIASES.get(content_type, frozenset({content_type}))


def check_file(
    data: bytes,
    raw_name: str,
    declared: str | None,
    *,
    max_bytes: int,
    allowed: frozenset[str] = ALLOWED_TYPES,
) -> CheckedFile:
    """Accept the upload or raise 413 / 415. `data` must already be capped by the reader.
    `allowed` narrows the allow-list (avatars)."""
    if len(data) > max_bytes:
        raise FileTooLarge(f"The file is larger than {max_bytes // (1024 * 1024)} MB.")
    if not data:
        raise UnsupportedMediaType("The file is empty.")
    display = sanitize_filename(raw_name)
    expected = EXTENSION_TYPES.get(extension_of(display))
    if expected is None or expected not in allowed:
        raise UnsupportedMediaType("This file type isn't supported.")
    content_type = sniff(data, expected)
    if content_type is None or not declared_matches(declared, content_type):
        raise UnsupportedMediaType("The file's contents don't match its type.")
    return CheckedFile(
        data=data,
        content_type=content_type,
        display_name=display,
        storage_name=storage_slug(display),
    )
