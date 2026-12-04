/**
 * T056 — Tiptap 3 spike checks (research R6). Results are recorded in docs/reports/T056.md.
 */
import { Editor, type JSONContent } from "@tiptap/core";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { ALLOWED_MARKS, ALLOWED_NODES, spikeExtensions } from "@/spikes/tiptap/extensions";
import { SpikeEditor } from "@/spikes/tiptap/spike-editor";

// jsdom lacks layout APIs that ProseMirror calls while handling selections.
beforeAll(() => {
  const rect = { x: 0, y: 0, top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0 };
  const proto = window.Range.prototype as unknown as Record<string, unknown>;
  proto.getClientRects = () => ({
    length: 0,
    item: () => null,
    [Symbol.iterator]: [][Symbol.iterator],
  });
  proto.getBoundingClientRect = () => ({ ...rect, toJSON: () => rect });
  document.elementFromPoint = () => null;
  // jsdom has no ClipboardEvent; ProseMirror's pasteHTML creates one.
  globalThis.ClipboardEvent ??= class extends Event {
    clipboardData = null;
  } as unknown as typeof ClipboardEvent;
});

let editors: Editor[] = [];
afterEach(() => {
  editors.forEach((e) => e.destroy());
  editors = [];
});

function makeEditor(content?: JSONContent | string): Editor {
  const editor = new Editor({ extensions: spikeExtensions(), content });
  editors.push(editor);
  return editor;
}

/** Every node/mark type and attribute in `doc` must be on the allow-list. */
function assertAllowListed(doc: JSONContent) {
  const walk = (node: JSONContent) => {
    expect(ALLOWED_NODES, `node ${node.type}`).toContain(node.type);
    if (node.type === "image")
      expect(Object.keys(node.attrs ?? {}).sort()).toEqual(["alt", "attachmentId"]);
    if (node.type === "fileAttachment")
      expect(Object.keys(node.attrs ?? {})).toEqual(["attachmentId"]);
    for (const mark of node.marks ?? []) {
      expect(ALLOWED_MARKS, `mark ${mark.type}`).toContain(mark.type);
      if (mark.type === "link") {
        expect(String(mark.attrs?.href)).toMatch(/^(https?:|mailto:)/);
      }
    }
    node.content?.forEach(walk);
  };
  walk(doc);
}

function paste(editor: Editor, html: string): JSONContent {
  editor.commands.setContent("");
  editor.view.pasteHTML(html);
  return editor.getJSON();
}

const FULL_DOC: JSONContent = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Title" }] },
    {
      type: "paragraph",
      content: [
        { type: "text", marks: [{ type: "bold" }], text: "bold " },
        { type: "text", marks: [{ type: "italic" }], text: "italic " },
        { type: "text", marks: [{ type: "underline" }], text: "under " },
        { type: "text", marks: [{ type: "code" }], text: "code " },
        {
          type: "text",
          marks: [
            {
              type: "link",
              attrs: {
                href: "https://example.com",
                target: "_blank",
                rel: "noopener noreferrer nofollow",
                class: null,
                title: null,
              },
            },
          ],
          text: "link",
        },
        { type: "hardBreak" },
        { type: "text", text: "مرحبا بالعالم — mixed English" },
      ],
    },
    {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [{ type: "paragraph", content: [{ type: "text", text: "one" }] }],
        },
      ],
    },
    {
      type: "orderedList",
      attrs: { start: 1, type: null },
      content: [
        {
          type: "listItem",
          content: [{ type: "paragraph", content: [{ type: "text", text: "two" }] }],
        },
      ],
    },
    {
      type: "blockquote",
      content: [{ type: "paragraph", content: [{ type: "text", text: "quote" }] }],
    },
    {
      type: "image",
      attrs: { attachmentId: "11111111-1111-4111-8111-111111111111", alt: "a cat" },
    },
    { type: "fileAttachment", attrs: { attachmentId: "22222222-2222-4222-8222-222222222222" } },
  ],
};

describe("T056 Tiptap 3 spike", () => {
  it("JSON round-trips identically through setContent/getJSON and a second editor", () => {
    const first = makeEditor(FULL_DOC).getJSON();
    const reloaded = makeEditor(JSON.parse(JSON.stringify(first)) as JSONContent).getJSON();
    expect(reloaded).toEqual(first);
    // Everything we put in survives (the editor only adds attribute defaults).
    expect(JSON.stringify(first)).toContain("مرحبا بالعالم");
    expect(first.content?.map((n) => n.type)).toEqual(FULL_DOC.content?.map((n) => n.type));
    assertAllowListed(first);
  });

  it("paste from Word keeps text and basic formatting, drops everything else", () => {
    const word = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><body>
      <p class=MsoNormal style="mso-margin-top-alt:auto"><span style='font-family:Calibri;color:red'>Hello
      <b>bold</b> <i>italic</i> <u>under</u> <s>strike</s></span><o:p></o:p></p>
      <table class=MsoTableGrid><tr><td><p>cell A</p></td><td><p>cell B</p></td></tr></table>
      <p><img src="file:///C:/Users/x/clip_image001.png" width=100></p>
      <h4>Deep heading</h4><hr>
      <p><a href="javascript:alert(1)">bad link</a> <a href="https://ok.example">good link</a></p>
      </body></html>`;
    const doc = paste(makeEditor(), word);
    assertAllowListed(doc);
    const text = JSON.stringify(doc);
    for (const kept of [
      "Hello",
      "bold",
      "italic",
      "under",
      "strike",
      "cell A",
      "cell B",
      "Deep heading",
      "bad link",
    ]) {
      expect(text).toContain(kept);
    }
    expect(text).not.toContain("javascript:");
    expect(text).not.toContain("clip_image001");
    expect(text).toContain("https://ok.example");
  });

  it("paste from Google Docs keeps headings, lists and marks only", () => {
    const gdocs = `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1234">
      <h2 dir="ltr"><span style="font-size:16pt">Section</span></h2>
      <ul><li dir="ltr"><p dir="ltr"><span style="font-weight:700">first</span></p></li></ul>
      <p dir="rtl"><span>نص عربي</span></p></b>`;
    const doc = paste(makeEditor(), gdocs);
    assertAllowListed(doc);
    expect(doc.content?.map((n) => n.type)).toEqual(
      expect.arrayContaining(["heading", "bulletList"]),
    );
    expect(JSON.stringify(doc)).toContain("نص عربي");
  });

  it("paste from the web drops scripts, iframes, event handlers and foreign images", () => {
    const web = `<div onclick="steal()"><script>alert(1)</script><iframe src="https://evil"></iframe>
      <p style="background:url(javascript:x)">safe text<img src="https://tracker.example/p.gif" onerror="x()"></p>
      <figure data-type="image" data-attachment-id="33333333-3333-4333-8333-333333333333" alt="ok"></figure>
      <svg><a href="javascript:x">svg link</a></svg></div>`;
    const doc = paste(makeEditor(), web);
    assertAllowListed(doc);
    const text = JSON.stringify(doc);
    expect(text).toContain("safe text");
    expect(text).not.toMatch(/script|iframe|onclick|onerror|tracker|javascript/);
    // Only an element already in our own attachment format becomes an image node; the server
    // still checks that the id belongs to the user and is in the save's attachment_ids.
    expect(text).toContain("33333333-3333-4333-8333-333333333333");
  });

  it("javascript:, data: and unknown-scheme links are refused when set programmatically", () => {
    const editor = makeEditor("<p>x</p>");
    editor.commands.selectAll();
    for (const href of [
      "javascript:alert(1)",
      "data:text/html,x",
      "vbscript:x",
      "file:///etc/passwd",
    ]) {
      editor.commands.setLink({ href });
      expect(JSON.stringify(editor.getJSON())).not.toContain(href.split(":")[0] + ":");
    }
    editor.commands.setLink({ href: "mailto:me@test.local" });
    expect(JSON.stringify(editor.getJSON())).toContain("mailto:me@test.local");
  });

  it("Arabic and mixed text get automatic direction, without storing it", () => {
    const editor = makeEditor("<p>مرحبا</p><h2>Hello مرحبا</h2>");
    const blocks = editor.view.dom.querySelectorAll("p, h2");
    expect(Array.from(blocks).map((b) => b.getAttribute("dir"))).toEqual(["auto", "auto"]);
    expect(editor.getText()).toContain("مرحبا");
    expect(JSON.stringify(editor.getJSON())).not.toContain("dir");
  });
});

describe("T056 spike toolbar accessibility", () => {
  it("is a labelled toolbar of labelled toggle buttons with roving focus", async () => {
    render(<SpikeEditor initialContent={{ type: "doc", content: [{ type: "paragraph" }] }} />);
    const toolbar = screen.getByRole("toolbar", { name: "Formatting" });
    expect(toolbar).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Bold" })).toBeEnabled());
    const bold = screen.getByRole("button", { name: "Bold" });
    expect(bold).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("textbox", { name: "Note content" })).toBeInTheDocument();

    bold.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("button", { name: "Italic" })).toHaveFocus();
    expect(bold).toHaveAttribute("tabindex", "-1");

    await userEvent.click(bold);
    await waitFor(() => expect(bold).toHaveAttribute("aria-pressed", "true"));
  });
});
