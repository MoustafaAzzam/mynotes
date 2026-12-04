/**
 * US2 review fixes: the editor can only produce documents the server allow-list accepts
 * (links, ordered-list and code-block attributes, link mark attributes, nesting depth).
 */
import { Editor, type JSONContent } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";

import { editorExtensions, isAllowedHref } from "@/lib/editor/extensions";
import { docDepth, emptyDraft, FIELD_MESSAGES, MAX_DEPTH, validateDraft } from "@/lib/notes/draft";

let editors: Editor[] = [];
afterEach(() => {
  editors.forEach((e) => e.destroy());
  editors = [];
});

function paste(html: string): JSONContent {
  const editor = new Editor({ extensions: editorExtensions(), content: "" });
  editors.push(editor);
  editor.view.pasteHTML(html);
  return editor.getJSON();
}

function find(node: JSONContent, type: string): JSONContent | undefined {
  if (node.type === type) return node;
  for (const child of node.content ?? []) {
    const hit = find(child, type);
    if (hit) return hit;
  }
  return undefined;
}

describe("isAllowedHref mirrors the server's string rule", () => {
  it.each([
    "https://example.com",
    "http://example.com/a?b=c#d",
    "https://user@example.com",
    "mailto:me@example.com",
    // 2,041 code points but 3,061 UTF-16 units: the server counts code points.
    `https://example.com/${"😀".repeat(1020)}${"a".repeat(1001)}`,
  ])("accepts %s", (href) => expect(isAllowedHref(href)).toBe(true));

  it.each([
    "https:example.com",
    "https:/example.com",
    "https://",
    "//example.com",
    "/relative",
    "javascript:alert(1)",
    "data:text/html,x",
    "https://exa mple.com",
    "java\tscript:x",
    "mailto:",
    "",
    `https://example.com/${"a".repeat(2030)}`,
  ])("rejects %j", (href) => expect(isAllowedHref(href)).toBe(false));
});

describe("pasted attributes are normalized to allow-listed values", () => {
  it("ordered list start and type", () => {
    const doc = paste('<ol start="-1" type="disc"><li><p>one</p></li></ol>');
    expect(find(doc, "orderedList")?.attrs).toMatchObject({ start: 1, type: null });

    const big = paste('<ol start="5000000"><li><p>one</p></li></ol>');
    expect(find(big, "orderedList")?.attrs).toMatchObject({ start: 1 });

    const fine = paste('<ol start="3" type="a"><li><p>one</p></li></ol>');
    expect(find(fine, "orderedList")?.attrs).toMatchObject({ start: 3, type: "a" });
  });

  it("a typed list shortcut with a huge number starts at 1", () => {
    const editor = new Editor({ extensions: editorExtensions(), content: "" });
    editors.push(editor);
    const typeText = (text: string) => {
      const { from, to } = editor.state.selection;
      const handled = editor.view.someProp("handleTextInput", (f) =>
        f(editor.view, from, to, text, () => editor.state.tr.insertText(text, from, to)),
      );
      if (!handled) editor.view.dispatch(editor.state.tr.insertText(text, from, to));
    };
    for (const ch of "2000000. ") typeText(ch);
    expect(find(editor.getJSON(), "orderedList")?.attrs).toMatchObject({ start: 1 });

    editor.commands.clearContent();
    for (const ch of "7. ") typeText(ch);
    expect(find(editor.getJSON(), "orderedList")?.attrs).toMatchObject({ start: 7 });
  });

  it("deleting the last block works (the changed range is at the end)", () => {
    const editor = new Editor({ extensions: editorExtensions(), content: "<p>a</p><p></p>" });
    editors.push(editor);
    editor.commands.focus("end");
    expect(() => editor.commands.joinBackward()).not.toThrow();
    expect(editor.getJSON().content).toHaveLength(1);

    editor.commands.setContent("<p>a</p><p>b</p>");
    expect(() => editor.commands.deleteRange({ from: 3, to: 6 })).not.toThrow();
    expect(editor.getText()).toBe("a");
  });

  it("code block language", () => {
    const doc = paste('<pre><code class="language-js{1,3}">x</code></pre>');
    expect(find(doc, "codeBlock")?.attrs).toMatchObject({ language: null });
    const fine = paste('<pre><code class="language-python">x</code></pre>');
    expect(find(fine, "codeBlock")?.attrs).toMatchObject({ language: "python" });
  });

  it("link class, title, target and rel", () => {
    const title = "t".repeat(300);
    const doc = paste(
      `<p><a href="https://ok.example" class="btn" title="${title}" target="_top" rel="opener">x</a></p>`,
    );
    const link = find(doc, "text")?.marks?.find((m) => m.type === "link");
    expect(link?.attrs).toMatchObject({
      href: "https://ok.example",
      class: null,
      target: "_blank",
      rel: "noopener noreferrer nofollow",
    });
    expect(String(link?.attrs?.title).length).toBe(200);
  });

  it("links the server would refuse are dropped, text kept", () => {
    const doc = paste('<p><a href="https:example.com">odd link</a></p>');
    expect(JSON.stringify(doc)).toContain("odd link");
    expect(JSON.stringify(doc)).not.toContain('"link"');
  });
});

describe("nesting depth", () => {
  function nested(levels: number): JSONContent {
    let node: JSONContent = { type: "paragraph", content: [{ type: "text", text: "deep" }] };
    for (let i = 0; i < levels - 3; i += 1) node = { type: "blockquote", content: [node] };
    return { type: "doc", content: [node] };
  }

  it("counts levels as the server does", () => {
    expect(docDepth(nested(MAX_DEPTH))).toBe(MAX_DEPTH);
  });

  it("handles a document with more children than a call takes as arguments", () => {
    const paragraph = { type: "paragraph", content: [{ type: "text", text: "x" }] };
    const huge: JSONContent = {
      type: "doc",
      content: Array.from({ length: 200_000 }, () => paragraph),
    };
    expect(docDepth(huge)).toBe(3);
  });

  it("blocks saving a document nested deeper than the server allows", () => {
    const ok = validateDraft({ ...emptyDraft(), title: "t", content: nested(MAX_DEPTH) });
    expect(ok.content).toBeUndefined();
    const deep = validateDraft({ ...emptyDraft(), title: "t", content: nested(MAX_DEPTH + 1) });
    expect(deep.content).toBe(FIELD_MESSAGES.contentTooDeep);
  });
});
