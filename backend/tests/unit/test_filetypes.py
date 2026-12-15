"""T109 — file type checks and safe names for attachments (research R9; data-model "Storage")."""

from __future__ import annotations

import base64
import codecs
import io
import zipfile

import pytest

from app.core.exceptions import PayloadTooLarge, UnsupportedMediaType
from app.modules.attachments.filetypes import (
    DOCX,
    PPTX,
    XLSX,
    check_file,
    sanitize_filename,
    storage_slug,
)

MIB = 1024 * 1024
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR" + b"\x00" * 64
JPEG = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00" + b"\x00" * 64
GIF = b"GIF89a" + b"\x00" * 64
WEBP = b"RIFF\x24\x00\x00\x00WEBPVP8 " + b"\x00" * 64
PDF = b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n1 0 obj\n" + b"\x00" * 32
ASCII_PDF = b"%PDF-1.4" + bytes([10]) + b"1 0 obj <<>> endobj %%EOF"
EXE = b"MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00\xff\xff" + b"\x00" * 64
# A real 1x1 animated PNG (acTL chunk): filetype reports image/apng.
APNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACGFjVEwAAAABAAAAAJiAy8QAAAAaZmNUTAAAAAAAAAAB"
    "AAAAAQAAAAAAAAAAAGQD6AAAeZxYXAAAAA1JREFUeNpj+M/A8B8ABQAB/6Zcm10AAAAASUVORK5CYII="
)
ARABIC = "ملاحظات الاجتماع"  # "meeting notes"


def ooxml(main_part: str, *, content_types: bool = True) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        if content_types:
            archive.writestr("[Content_Types].xml", "<Types/>")
        archive.writestr(main_part, "<x/>")
    return buffer.getvalue()


def check(data: bytes, name: str, declared: str | None = None, max_bytes: int = 10 * MIB):
    return check_file(data, name, declared, max_bytes=max_bytes)


@pytest.mark.parametrize(
    ("data", "name", "declared", "content_type"),
    [
        (PNG, "photo.png", "image/png", "image/png"),
        (JPEG, "photo.JPG", "image/jpeg", "image/jpeg"),
        (JPEG, "photo.jpeg", "image/pjpeg", "image/jpeg"),
        (GIF, "anim.gif", "image/gif", "image/gif"),
        (WEBP, "pic.webp", "image/webp", "image/webp"),
        (PDF, "report.pdf", "application/pdf", "application/pdf"),
        (b"hello\n", "notes.txt", "text/plain", "text/plain"),
        ("# عنوان\n".encode(), "readme.md", "", "text/markdown"),
        (b"a,b\n1,2\n", "data.csv", "application/vnd.ms-excel", "text/csv"),  # Windows browsers
        # US5 review: text that starts like a two-letter binary signature (BMP "BM", EXE "MZ").
        (b"BMI,Weight,Height\n24,70,170\n", "health.csv", "text/csv", "text/csv"),
        (b"MZ notes\n", "notes.md", "text/markdown", "text/markdown"),
        # Other short ASCII signatures (MP3 "ID3", PostScript "%!"): still text (review round 3).
        (b"ID3,name,value\n1,2,3\n", "data.csv", "text/csv", "text/csv"),
        (b"%!important note\n", "notes.txt", "text/plain", "text/plain"),
        # Only a full GIF or PDF header counts against text (review round 5).
        (b"GIFs I like", "notes.md", "text/markdown", "text/markdown"),
        (b"GIF,count", "data.csv", "text/csv", "text/csv"),
        (b"%PDF notes", "notes.txt", "text/plain", "text/plain"),
        (APNG, "reaction.png", "image/png", "image/png"),
        (ooxml("word/document.xml"), "letter.docx", DOCX, DOCX),
        (ooxml("xl/workbook.xml"), "sheet.xlsx", XLSX, XLSX),
        (ooxml("ppt/presentation.xml"), "deck.pptx", "application/octet-stream", PPTX),
    ],
)
def test_allowed_files_are_accepted_with_their_sniffed_type(
    data: bytes, name: str, declared: str, content_type: str
) -> None:
    assert check(data, name, declared).content_type == content_type


def test_a_renamed_executable_is_rejected() -> None:
    with pytest.raises(UnsupportedMediaType):
        check(EXE, "cute-cat.png", "image/png")


@pytest.mark.parametrize(
    ("data", "name", "declared"),
    [
        (PNG, "photo.png", "image/jpeg"),  # declared ≠ sniffed
        (JPEG, "photo.png", "image/png"),  # extension ≠ sniffed
        (PDF, "photo.png", None),
        (PNG, "photo.svg", "image/svg+xml"),  # SVG is never allowed
        (b"<svg onload=alert(1)>", "x.svg", "image/svg+xml"),
        (b"echo hi", "run.sh", "text/x-sh"),
        (EXE, "setup.exe", "application/x-msdownload"),
        (PNG, "noextension", "image/png"),
        (b"\xff\xfe\x00bad", "notes.txt", "text/plain"),  # not UTF-8
        (b"text\x00with nul", "notes.txt", "text/plain"),
        (EXE, "notes.txt", "text/plain"),  # a binary format posing as text (not UTF-8)
        # An all-ASCII PDF is still a PDF, even named .txt (US5 review round 2).
        (ASCII_PDF, "report.txt", "text/plain"),
        (codecs.BOM_UTF8 + ASCII_PDF, "report.txt", "text/plain"),  # BOM first (round 6)
        (codecs.BOM_UTF8 + ASCII_PDF, "report.pdf", "application/pdf"),  # a PDF starts %PDF-
        # Only the short prefix the library checks: not a real GIF or PDF (round 6).
        (b"GIFs I like", "a.gif", "image/gif"),
        (b"%PDF notes", "a.pdf", "application/pdf"),
        # Known trade-off: text starting with a full GIF header is refused (review round 4).
        (b"GIF89a vs GIF87a: differences", "notes.md", "text/markdown"),
        (ooxml("word/document.xml"), "sheet.xlsx", XLSX),  # wrong kind of OOXML
        (ooxml("word/document.xml", content_types=False), "letter.docx", DOCX),
        (b"PK\x03\x04 not really a zip", "letter.docx", DOCX),
        (b"", "empty.txt", "text/plain"),
    ],
)
def test_mismatched_or_unsupported_files_are_rejected(
    data: bytes, name: str, declared: str | None
) -> None:
    with pytest.raises(UnsupportedMediaType):
        check(data, name, declared)


def test_the_size_limit() -> None:
    assert check(b"x" * 100, "a.txt", max_bytes=100).content_type == "text/plain"
    with pytest.raises(PayloadTooLarge):
        check(b"x" * 101, "a.txt", max_bytes=100)


@pytest.mark.parametrize(
    ("raw", "display"),
    [
        ("report.pdf", "report.pdf"),
        ("../../etc/passwd.txt", "passwd.txt"),
        ("C:\\Users\\me\\Desktop\\plan.docx", "plan.docx"),
        ("bad\x00na\x1fme.txt", "badname.txt"),
        (f"notes{chr(0x2028)}draft.txt", "notesdraft.txt"),  # line separator (US5 review)
        (f"invoice{chr(0x202E)}fdp.exe.txt", "invoicefdp.exe.txt"),  # bidi override removed
        (f"{ARABIC}.pdf", f"{ARABIC}.pdf"),  # Unicode kept for display
        ("  .hidden.txt  ", "hidden.txt"),
        ("...", "file"),
        ("", "file"),
    ],
)
def test_display_names_are_sanitized(raw: str, display: str) -> None:
    assert sanitize_filename(raw) == display


def test_display_names_are_at_most_255_bytes_and_keep_the_extension() -> None:
    name = sanitize_filename(ARABIC * 40 + ".pdf")  # Arabic letters are 2 bytes each
    assert len(name.encode("utf-8")) <= 255
    assert name.endswith(".pdf")
    name.encode("utf-8").decode("utf-8")  # cut on a character boundary


def test_decomposed_names_are_normalized_to_nfc() -> None:
    assert sanitize_filename("Cafe" + chr(0x301) + ".txt") == "Caf" + chr(0xE9) + ".txt"


@pytest.mark.parametrize(
    ("display", "slug"),
    [
        ("report-q3.pdf", "report-q3.pdf"),
        ("My Report (final).PDF", "My-Report-final.pdf"),
        ("Caf" + chr(0xE9) + " menu.txt", "Cafe-menu.txt"),
        (f"{ARABIC}.pdf", "file.pdf"),
        ("ملاحظات 2026.docx", "2026.docx"),
        ("noext", "noext"),
        ("x" * 300 + ".pdf", "x" * 96 + ".pdf"),
    ],
)
def test_storage_keys_are_ascii_slugs(display: str, slug: str) -> None:
    result = storage_slug(display)
    assert result == slug
    assert result.isascii() and len(result) <= 100


def test_checked_files_carry_both_names() -> None:
    checked = check(PDF, f"{ARABIC}.pdf", "application/pdf")
    assert checked.display_name == f"{ARABIC}.pdf"
    assert checked.storage_name == "file.pdf"
    assert not checked.is_image
    assert check(PNG, "a.png").is_image
