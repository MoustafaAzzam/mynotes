"""Rich-text document validation and plain-text derivation (T067; research R6, contracts
`RichTextDoc`; FR-EDITOR-01..03, FR-NOTE-06; Art. V.4).

Notes are stored as Tiptap/ProseMirror JSON. Nothing in a stored document is trusted as markup:
every node, mark and attribute must be on the allow-list below, link hrefs must use a safe
scheme, and image/file nodes may carry only an attachment id (never a URL). The server derives
`content_text` itself, so search text and snippets can't be spoofed by the client.

Tiptap 3 always emits a few default attributes (link `target`/`rel`/`class`/`title`, ordered
list `type`, code block `language`; T056 findings 2-3). They are accepted only with their known
safe values.
"""

from __future__ import annotations

import json
import re
import uuid
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

MAX_CONTENT_BYTES = 1_048_576
MAX_DEPTH = 20
MAX_ALT_CHARS = 200
MAX_LINK_TITLE_CHARS = 200
MAX_HREF_CHARS = 2048

SAFE_LINK_SCHEMES = frozenset({"http", "https", "mailto"})
LINK_REL = "noopener noreferrer nofollow"

# Characters that do not count as content for blank detection (beyond str.isspace()).
_INVISIBLE = "\u200b\u200c\u200d\u2060\ufeff"
_LANGUAGE_RE = re.compile(r"[A-Za-z0-9_+#.-]{1,32}")
# Control characters and whitespace anywhere in an href (browsers strip some of them, which is
# how "java\tscript:" smuggles a scheme past naive checks).
_HREF_FORBIDDEN_RE = re.compile(r"[\x00-\x20\x7f]")


class RichTextError(ValueError):
    """The document is not an allowed rich-text document. The message is safe to show."""


class ContentTooLarge(RichTextError):
    """The serialized document exceeds MAX_CONTENT_BYTES."""


@dataclass(frozen=True)
class RichTextResult:
    text: str
    attachment_ids: frozenset[uuid.UUID] = field(default_factory=frozenset)


AttrCheck = Callable[[Any], bool]


def _is_none(value: Any) -> bool:
    return value is None


def _uuid(value: Any) -> bool:
    if not isinstance(value, str):
        return False
    try:
        uuid.UUID(value)
    except ValueError:
        return False
    return True


def _int_between(low: int, high: int) -> AttrCheck:
    def check(value: Any) -> bool:
        return isinstance(value, int) and not isinstance(value, bool) and low <= value <= high

    return check


def _short_text(limit: int) -> AttrCheck:
    def check(value: Any) -> bool:
        return isinstance(value, str) and len(value) <= limit

    return check


def _optional(check: AttrCheck) -> AttrCheck:
    return lambda value: value is None or check(value)


def is_safe_href(href: Any) -> bool:
    """True for absolute http(s) URLs with a host, and mailto: addresses."""
    if not isinstance(href, str) or not href or len(href) > MAX_HREF_CHARS:
        return False
    if _HREF_FORBIDDEN_RE.search(href):
        return False
    scheme, sep, rest = href.partition(":")
    if not sep or scheme.lower() not in SAFE_LINK_SCHEMES:
        return False
    if scheme.lower() == "mailto":
        return bool(rest)
    if not rest.startswith("//"):
        return False
    host = rest[2:].split("/", 1)[0].split("?", 1)[0].split("#", 1)[0]
    return bool(host.rsplit("@", 1)[-1])


@dataclass(frozen=True)
class _Spec:
    attrs: Mapping[str, AttrCheck] = field(default_factory=dict)
    required: frozenset[str] = frozenset()
    leaf: bool = False  # may not have `content`
    block: bool = True  # contributes a line to the derived text


_NODES: Mapping[str, _Spec] = {
    "doc": _Spec(),
    "paragraph": _Spec(),
    "heading": _Spec(attrs={"level": _int_between(1, 3)}, required=frozenset({"level"})),
    "text": _Spec(leaf=True, block=False),
    "bulletList": _Spec(),
    "orderedList": _Spec(
        attrs={
            "start": _int_between(0, 1_000_000),
            "type": _optional(lambda v: v in {"1", "a", "A", "i", "I"}),
        }
    ),
    "listItem": _Spec(),
    "blockquote": _Spec(),
    "codeBlock": _Spec(
        attrs={
            "language": _optional(lambda v: isinstance(v, str) and bool(_LANGUAGE_RE.fullmatch(v)))
        }
    ),
    "hardBreak": _Spec(leaf=True, block=False),
    "horizontalRule": _Spec(leaf=True),
    "image": _Spec(
        attrs={"attachmentId": _uuid, "alt": _optional(_short_text(MAX_ALT_CHARS))},
        required=frozenset({"attachmentId"}),
        leaf=True,
    ),
    "fileAttachment": _Spec(
        attrs={"attachmentId": _uuid}, required=frozenset({"attachmentId"}), leaf=True
    ),
}

_MARKS: Mapping[str, _Spec] = {
    "bold": _Spec(),
    "italic": _Spec(),
    "underline": _Spec(),
    "strike": _Spec(),
    "code": _Spec(),
    "link": _Spec(
        attrs={
            "href": is_safe_href,
            "target": _optional(lambda v: v == "_blank"),
            "rel": _optional(lambda v: v == LINK_REL),
            "class": _is_none,
            "title": _optional(_short_text(MAX_LINK_TITLE_CHARS)),
        },
        required=frozenset({"href"}),
    ),
}

_NODE_KEYS = frozenset({"type", "attrs", "content", "marks", "text"})
_MARK_KEYS = frozenset({"type", "attrs"})


def _check_attrs(kind: str, name: str, spec: _Spec, attrs: Any) -> None:
    if attrs is None:
        attrs = {}
    if not isinstance(attrs, dict):
        raise RichTextError(f"The {kind} '{name}' has invalid attributes.")
    for key, value in attrs.items():
        check = spec.attrs.get(key)
        if check is None or not check(value):
            raise RichTextError(f"The {kind} '{name}' has a disallowed attribute '{key}'.")
    missing = spec.required - attrs.keys()
    if missing:
        raise RichTextError(f"The {kind} '{name}' is missing '{sorted(missing)[0]}'.")


def _check_marks(marks: Any) -> None:
    if not isinstance(marks, list):
        raise RichTextError("Text formatting is invalid.")
    for mark in marks:
        if not isinstance(mark, dict) or set(mark) - _MARK_KEYS:
            raise RichTextError("Text formatting is invalid.")
        name = mark.get("type")
        spec = _MARKS.get(name) if isinstance(name, str) else None
        if spec is None:
            raise RichTextError("The document uses formatting that is not allowed.")
        _check_attrs("formatting", str(name), spec, mark.get("attrs"))


def _walk(node: Any, depth: int, attachment_ids: set[uuid.UUID]) -> None:
    if depth > MAX_DEPTH:
        raise RichTextError(f"The document is nested more than {MAX_DEPTH} levels deep.")
    if not isinstance(node, dict) or set(node) - _NODE_KEYS:
        raise RichTextError("The document structure is invalid.")
    name = node.get("type")
    spec = _NODES.get(name) if isinstance(name, str) else None
    if spec is None or (name == "doc") != (depth == 1):
        raise RichTextError("The document contains content that is not allowed.")
    _check_attrs("element", str(name), spec, node.get("attrs"))

    if name == "text":
        value = node.get("text")
        if not isinstance(value, str) or not value:
            raise RichTextError("The document contains invalid text.")
        if "marks" in node:
            _check_marks(node["marks"])
    elif "text" in node or "marks" in node:
        raise RichTextError("The document structure is invalid.")

    if name in {"image", "fileAttachment"}:
        attachment_ids.add(uuid.UUID(node["attrs"]["attachmentId"]))

    children = node.get("content")
    if children is None:
        return
    if not isinstance(children, list) or (spec.leaf and children):
        raise RichTextError("The document structure is invalid.")
    for child in children:
        _walk(child, depth + 1, attachment_ids)


def _serialized_size(doc: Any) -> int:
    return len(json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


def _lines(node: Mapping[str, Any], out: list[str], current: list[str]) -> None:
    name = node.get("type")
    if name == "text":
        current.append(str(node.get("text", "")))
        return
    if name == "hardBreak":
        current.append("\n")
        return
    children = node.get("content") or []
    if name in {"paragraph", "heading", "codeBlock"}:
        line: list[str] = []
        for child in children:
            _lines(child, out, line)
        out.append("".join(line))
        return
    for child in children:
        _lines(child, out, current)


def derive_text(doc: Mapping[str, Any]) -> str:
    """Plain text of a (validated) document: one line per text block, hard breaks as newlines,
    empty blocks and attachment nodes skipped, outer whitespace trimmed."""
    out: list[str] = []
    _lines(doc, out, [])
    return "\n".join(line for line in out if line.strip()).strip()


def is_blank(doc: Mapping[str, Any]) -> bool:
    """True when the document has no visible text (empty paragraphs, whitespace, zero-width
    characters and hard breaks only). Attachment-only documents count as blank (research R6)."""
    stripped = derive_text(doc).translate({ord(c): None for c in _INVISIBLE})
    return not stripped.strip()


def validate_doc(doc: Any) -> RichTextResult:
    """Validate `doc` against the allow-list. Returns its derived text and the attachment ids
    it references. Raises ContentTooLarge (> 1 MB) or RichTextError."""
    # Walk first: it stops at MAX_DEPTH, so the recursive serializer below never sees a
    # pathologically deep document.
    attachment_ids: set[uuid.UUID] = set()
    _walk(doc, 1, attachment_ids)
    if _serialized_size(doc) > MAX_CONTENT_BYTES:
        raise ContentTooLarge("The note is too large (maximum 1 MB).")
    return RichTextResult(text=derive_text(doc), attachment_ids=frozenset(attachment_ids))
