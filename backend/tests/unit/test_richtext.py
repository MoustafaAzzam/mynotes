"""T058 — rich-text validator (research R6; contracts `RichTextDoc`; FR-EDITOR-01..03, FR-NOTE-06).

The allow-list follows the contract: nodes doc, paragraph, heading(level 1-3), text, bulletList,
orderedList, listItem, blockquote, codeBlock, hardBreak, horizontalRule, image, fileAttachment;
marks bold, italic, underline, strike, code, link. Attributes Tiptap 3 always emits (link
target/rel/class/title, orderedList type, codeBlock language) are accepted only with their
known safe values (T056 findings 2-3).
"""

from __future__ import annotations

import json
import uuid
from typing import Any

import pytest

from app.core.richtext import (
    MAX_CONTENT_BYTES,
    MAX_DEPTH,
    ContentTooLarge,
    RichTextError,
    derive_text,
    is_blank,
    validate_doc,
)

IMG = "11111111-1111-4111-8111-111111111111"
FILE = "22222222-2222-4222-8222-222222222222"


def text(value: str, *marks: dict[str, Any]) -> dict[str, Any]:
    node: dict[str, Any] = {"type": "text", "text": value}
    if marks:
        node["marks"] = list(marks)
    return node


def para(*children: dict[str, Any]) -> dict[str, Any]:
    return {"type": "paragraph", "content": list(children)} if children else {"type": "paragraph"}


def doc(*blocks: dict[str, Any]) -> dict[str, Any]:
    return {"type": "doc", "content": list(blocks)}


def link(href: str, **attrs: Any) -> dict[str, Any]:
    return {"type": "link", "attrs": {"href": href, **attrs}}


TIPTAP_LINK = {
    "target": "_blank",
    "rel": "noopener noreferrer nofollow",
    "class": None,
    "title": None,
}

FULL = doc(
    {"type": "heading", "attrs": {"level": 2}, "content": [text("Heading")]},
    para(
        text("b", {"type": "bold"}),
        text("i", {"type": "italic"}),
        text("u", {"type": "underline"}),
        text("s", {"type": "strike"}),
        text("c", {"type": "code"}),
        text("site", link("https://example.com", **TIPTAP_LINK)),
        {"type": "hardBreak"},
        text("mail", link("mailto:me@example.com")),
    ),
    {
        "type": "bulletList",
        "content": [{"type": "listItem", "content": [para(text("one"))]}],
    },
    {
        "type": "orderedList",
        "attrs": {"start": 3, "type": None},
        "content": [{"type": "listItem", "content": [para(text("two"))]}],
    },
    {"type": "blockquote", "content": [para(text("quote"))]},
    {"type": "codeBlock", "attrs": {"language": "python"}, "content": [text("x = 1")]},
    {"type": "horizontalRule"},
    {"type": "image", "attrs": {"attachmentId": IMG, "alt": "a cat"}},
    {"type": "fileAttachment", "attrs": {"attachmentId": FILE}},
)


# ---------------------------------------------------------------- allow-list: accepted


def test_full_allow_listed_document_is_accepted() -> None:
    result = validate_doc(FULL)
    assert result.attachment_ids == {uuid.UUID(IMG), uuid.UUID(FILE)}
    assert "Heading" in result.text
    assert "quote" in result.text


@pytest.mark.parametrize("level", [1, 2, 3])
def test_heading_levels_1_to_3(level: int) -> None:
    validate_doc(doc({"type": "heading", "attrs": {"level": level}, "content": [text("h")]}))


def test_empty_attrs_and_missing_content_are_fine() -> None:
    validate_doc(doc({"type": "paragraph", "attrs": {}}, para(text("x"))))


# ---------------------------------------------------------------- allow-list: rejected


@pytest.mark.parametrize(
    "bad",
    [
        pytest.param({"type": "doc", "content": [{"type": "table", "content": []}]}, id="node"),
        pytest.param({"type": "doc", "content": [{"type": "iframe"}]}, id="iframe"),
        pytest.param(doc(para(text("x", {"type": "highlight"}))), id="mark"),
        pytest.param(
            doc(para(text("x", {"type": "textStyle", "attrs": {"color": "red"}}))), id="style"
        ),
        pytest.param(doc({"type": "paragraph", "attrs": {"dir": "rtl"}}), id="dir-attr"),
        pytest.param(doc({"type": "paragraph", "attrs": {"style": "x"}}), id="style-attr"),
        pytest.param(
            doc({"type": "heading", "attrs": {"level": 4}, "content": [text("h")]}), id="h4"
        ),
        pytest.param(
            doc({"type": "heading", "attrs": {"level": "1"}, "content": [text("h")]}), id="h-str"
        ),
        pytest.param(
            doc({"type": "image", "attrs": {"attachmentId": IMG, "src": "https://x/y.png"}}),
            id="img-src",
        ),
        pytest.param(doc({"type": "image", "attrs": {"attachmentId": "not-a-uuid"}}), id="img-id"),
        pytest.param(
            doc({"type": "image", "attrs": {"attachmentId": IMG, "alt": "a" * 201}}), id="alt-long"
        ),
        pytest.param(doc({"type": "fileAttachment", "attrs": {}}), id="file-no-id"),
        pytest.param(
            doc({"type": "fileAttachment", "attrs": {"attachmentId": FILE, "name": "x"}}),
            id="file-extra",
        ),
        pytest.param(doc(para(text("x", link("https://a.b", onclick="x()")))), id="link-attr"),
        pytest.param(doc(para(text("x", link("https://a.b", target="_top")))), id="link-target"),
        pytest.param(doc(para(text("x", link("https://a.b", rel="opener")))), id="link-rel"),
        pytest.param(
            doc(para(text("x", link("https://a.b", **{"class": "evil"})))), id="link-class"
        ),
        pytest.param(
            doc({"type": "orderedList", "attrs": {"start": -1}, "content": []}), id="ol-start"
        ),
        pytest.param(
            doc({"type": "orderedList", "attrs": {"type": "<x>"}, "content": []}), id="ol-type"
        ),
        pytest.param(doc({"type": "codeBlock", "attrs": {"language": "a b<"}}), id="code-lang"),
        pytest.param(doc({"type": "paragraph", "html": "<b>x</b>"}), id="node-key"),
        pytest.param(doc(para({"type": "text", "text": 5})), id="text-type"),
        pytest.param(doc(para({"type": "text", "text": ""})), id="text-empty"),
        pytest.param(doc({"type": "hardBreak", "content": [text("x")]}), id="leaf-content"),
        pytest.param(doc({"type": "paragraph", "text": "x"}), id="text-on-block"),
        pytest.param({"type": "paragraph", "content": []}, id="root-not-doc"),
        pytest.param({"type": "doc", "content": "x"}, id="content-not-list"),
        pytest.param({"type": "doc", "content": [None]}, id="child-not-object"),
        pytest.param(["doc"], id="not-object"),
    ],
)
def test_unknown_or_malformed_content_is_rejected(bad: Any) -> None:
    with pytest.raises(RichTextError):
        validate_doc(bad)


@pytest.mark.parametrize(
    "href",
    [
        "javascript:alert(1)",
        "JavaScript:alert(1)",
        " javascript:alert(1)",
        "java\tscript:alert(1)",
        "data:text/html;base64,PHNjcmlwdD4=",
        "vbscript:msgbox",
        "file:///etc/passwd",
        "//evil.example/x",
        "/relative/path",
        "https://",
        "",
    ],
)
def test_unsafe_or_relative_link_hrefs_are_rejected(href: str) -> None:
    with pytest.raises(RichTextError):
        validate_doc(doc(para(text("x", link(href)))))


@pytest.mark.parametrize(
    "href", ["http://example.com", "https://example.com/a?b=c#d", "mailto:someone@example.com"]
)
def test_safe_link_hrefs_are_accepted(href: str) -> None:
    validate_doc(doc(para(text("x", link(href)))))


# ---------------------------------------------------------------- size and depth caps


def nested(levels: int) -> dict[str, Any]:
    """A document whose deepest node (the text) sits `levels` levels down, counting doc as 1."""
    node: dict[str, Any] = text("deep")
    node = para(node)
    for _ in range(levels - 3):
        node = {"type": "blockquote", "content": [node]}
    return doc(node)


def test_depth_at_the_cap_is_accepted() -> None:
    validate_doc(nested(MAX_DEPTH))


def test_depth_over_the_cap_is_rejected() -> None:
    assert MAX_DEPTH == 20
    with pytest.raises(RichTextError):
        validate_doc(nested(MAX_DEPTH + 1))


def test_content_over_1_mb_is_rejected_as_too_large() -> None:
    assert MAX_CONTENT_BYTES == 1_048_576
    big = doc(*[para(text("x" * 1000)) for _ in range(1100)])
    assert len(json.dumps(big).encode()) > MAX_CONTENT_BYTES
    with pytest.raises(ContentTooLarge):
        validate_doc(big)


def test_size_counts_utf8_bytes_not_characters() -> None:
    # 400k Arabic letters = 800k bytes in UTF-8: under the cap.
    validate_doc(doc(para(text("ع" * 400_000))))
    with pytest.raises(ContentTooLarge):
        validate_doc(doc(para(text("ع" * 530_000))))


def test_content_too_large_is_a_rich_text_error() -> None:
    assert issubclass(ContentTooLarge, RichTextError)


# ---------------------------------------------------------------- derived text


def test_derive_text_joins_blocks_with_newlines() -> None:
    d = doc(
        {"type": "heading", "attrs": {"level": 1}, "content": [text("Title")]},
        para(text("Hello "), text("world", {"type": "bold"})),
        para(text("line1"), {"type": "hardBreak"}, text("line2")),
        {"type": "bulletList", "content": [{"type": "listItem", "content": [para(text("item"))]}]},
    )
    assert derive_text(d) == "Title\nHello world\nline1\nline2\nitem"


def test_derive_text_keeps_arabic_and_mixed_text_exactly() -> None:
    d = doc(para(text("مرحبا بالعالم")), para(text("Mixed: مرحبا Hello 123")))
    assert derive_text(d) == "مرحبا بالعالم\nMixed: مرحبا Hello 123"


def test_derive_text_skips_attachment_nodes_and_empty_blocks() -> None:
    d = doc(
        para(),
        para(text("body")),
        {"type": "image", "attrs": {"attachmentId": IMG, "alt": "cat"}},
        {"type": "horizontalRule"},
        para(),
    )
    assert derive_text(d) == "body"


def test_validate_doc_returns_the_derived_text() -> None:
    d = doc(para(text("  padded  ")))
    assert validate_doc(d).text == derive_text(d) == "padded"


# ---------------------------------------------------------------- blank detection


@pytest.mark.parametrize(
    "d",
    [
        pytest.param(doc(), id="no-content"),
        pytest.param({"type": "doc"}, id="no-content-key"),
        pytest.param(doc(para()), id="empty-paragraph"),
        pytest.param(doc(para(), para(), para()), id="empty-paragraphs"),
        pytest.param(doc(para(text("   \t "))), id="whitespace"),
        pytest.param(doc(para(text("\u00a0\u3000"))), id="unicode-spaces"),
        pytest.param(doc(para(text("\u200b\u200c\u200d\ufeff\u2060"))), id="zero-width"),
        pytest.param(doc(para({"type": "hardBreak"}, {"type": "hardBreak"})), id="hard-breaks"),
        pytest.param(
            doc(
                {
                    "type": "bulletList",
                    "content": [
                        {"type": "listItem", "content": [para()]},
                        {"type": "listItem", "content": [para(text(" "))]},
                    ],
                }
            ),
            id="empty-list-items",
        ),
        pytest.param(doc({"type": "blockquote", "content": [para()]}), id="empty-quote"),
        pytest.param(doc({"type": "horizontalRule"}), id="only-rule"),
    ],
)
def test_blank_documents(d: dict[str, Any]) -> None:
    assert is_blank(d)


@pytest.mark.parametrize(
    "d",
    [
        pytest.param(doc(para(text("x"))), id="latin"),
        pytest.param(doc(para(text("ع"))), id="arabic"),
        pytest.param(doc(para(), para(text(" . "))), id="punctuation"),
        pytest.param(doc({"type": "codeBlock", "content": [text("0")]}), id="code"),
    ],
)
def test_non_blank_documents(d: dict[str, Any]) -> None:
    assert not is_blank(d)
