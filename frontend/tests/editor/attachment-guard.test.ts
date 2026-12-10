/**
 * US5 review: image/file nodes for files that are not on the note are dropped, whether they
 * arrive by paste (from another note) or come back through Undo after Remove.
 */
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";

import { AttachmentGuard } from "@/lib/editor/attachment-guard";
import { editorExtensions } from "@/lib/editor/extensions";

const KNOWN = "a1000000-0000-4000-8000-000000000001";
const FOREIGN = "b2000000-0000-4000-8000-000000000002";

const WITH_IMAGE = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "text" }] },
    { type: "image", attrs: { attachmentId: KNOWN, alt: "" } },
  ],
};

let editor: Editor | undefined;
afterEach(() => editor?.destroy());

function make(known: Set<string>, content: object | string = "<p>text</p>") {
  editor = new Editor({
    extensions: [
      ...editorExtensions(),
      AttachmentGuard.configure({ isKnown: (id) => known.has(id) }),
    ],
    content,
  });
  return editor;
}

function ids(e: Editor): string[] {
  const found: string[] = [];
  e.state.doc.descendants((node) => {
    if (node.attrs.attachmentId) found.push(node.attrs.attachmentId as string);
  });
  return found;
}

describe("attachment guard", () => {
  it("keeps nodes for the note's own files", () => {
    const e = make(new Set([KNOWN]));
    e.commands.insertContent({ type: "image", attrs: { attachmentId: KNOWN, alt: "" } });
    expect(ids(e)).toEqual([KNOWN]);
  });

  it("drops a pasted image or file card of another note", () => {
    const e = make(new Set([KNOWN]));
    e.commands.insertContent(
      `<figure data-type="image" data-attachment-id="${FOREIGN}"></figure>` +
        `<div data-type="file-attachment" data-attachment-id="${FOREIGN}"></div>`,
    );
    expect(ids(e)).toEqual([]);
    expect(e.getText()).toContain("text");
  });

  it("(control) Undo brings the node back while its file is still on the note", () => {
    const e = make(new Set([KNOWN]), WITH_IMAGE);
    let pos = -1;
    e.state.doc.descendants((node, p) => {
      if (node.type.name === "image") pos = p;
    });
    e.chain()
      .deleteRange({ from: pos, to: pos + 1 })
      .run();
    expect(ids(e)).toEqual([]);
    e.commands.undo();
    expect(ids(e)).toEqual([KNOWN]);
  });

  it("drops a node brought back by Undo after its file left the note", () => {
    const known = new Set([KNOWN]);
    const e = make(known, WITH_IMAGE);
    // The user deletes the node, then removes the file from the note.
    let pos = -1;
    e.state.doc.descendants((node, p) => {
      if (node.type.name === "image") pos = p;
    });
    e.chain()
      .deleteRange({ from: pos, to: pos + 1 })
      .run();
    known.delete(KNOWN);
    e.commands.undo();
    expect(ids(e)).toEqual([]);
  });
});
