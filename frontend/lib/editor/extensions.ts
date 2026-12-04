/**
 * Tiptap 3 configuration for note content (T072; research R6; T056 spike GO).
 *
 * The node and mark set matches the server allow-list (contract `RichTextDoc`): paragraph,
 * heading 1–3, bold, italic, underline, strike, inline code, link, bullet/ordered list,
 * blockquote, code block, hard break, horizontal rule, plus the custom `image` and
 * `fileAttachment` nodes whose only attributes are `attachmentId` (+ `alt` for images).
 * Anything else that is pasted is dropped by the schema.
 */
import { Extension, mergeAttributes, Node } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import StarterKit from "@tiptap/starter-kit";

export const LINK_PROTOCOLS = ["http", "https", "mailto"] as const;

/**
 * The server's rule (backend/app/core/richtext.py `is_safe_href`), applied to the raw string
 * that gets stored: `http(s)://host…` or `mailto:…`, no whitespace or control characters.
 * `new URL()` is not enough: it accepts `https:example.com`, which the server rejects.
 */
export function isAllowedHref(href: string): boolean {
  if (!href || [...href].length > 2048 || /[\x00-\x20\x7f]/.test(href)) return false;
  const colon = href.indexOf(":");
  if (colon <= 0) return false;
  const scheme = href.slice(0, colon).toLowerCase();
  const rest = href.slice(colon + 1);
  if (!(LINK_PROTOCOLS as readonly string[]).includes(scheme)) return false;
  if (scheme === "mailto") return rest.length > 0;
  if (!rest.startsWith("//")) return false;
  const host = rest.slice(2).split(/[/?#]/, 1)[0] ?? "";
  return (host.split("@").pop() ?? "").length > 0;
}

/**
 * Attachment placeholders until US5 renders them (signed URLs resolved through the API).
 * Only our own `data-attachment-id` markup parses into these nodes, so a pasted `<img src>`
 * is dropped.
 */
export const ImageNode = Node.create({
  name: "image",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes() {
    return {
      attachmentId: {
        default: null,
        parseHTML: (el) => el.getAttribute("data-attachment-id"),
        renderHTML: (attrs) => ({ "data-attachment-id": attrs.attachmentId }),
      },
      alt: {
        default: "",
        parseHTML: (el) => el.getAttribute("alt") ?? "",
        renderHTML: (attrs) => ({ alt: attrs.alt }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'figure[data-type="image"][data-attachment-id]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      "figure",
      mergeAttributes(
        { "data-type": "image", class: "my-2 rounded-md border border-dashed p-3 text-sm" },
        HTMLAttributes,
      ),
      "Image attachment",
    ];
  },
});

export const FileAttachmentNode = Node.create({
  name: "fileAttachment",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes() {
    return {
      attachmentId: {
        default: null,
        parseHTML: (el) => el.getAttribute("data-attachment-id"),
        renderHTML: (attrs) => ({ "data-attachment-id": attrs.attachmentId }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-type="file-attachment"][data-attachment-id]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(
        {
          "data-type": "file-attachment",
          class: "my-2 rounded-md border border-dashed p-3 text-sm",
        },
        HTMLAttributes,
      ),
      "File attachment",
    ];
  },
});

/**
 * `dir="auto"` on every text block, so Arabic and mixed text lay out correctly. A view-only
 * decoration: Tiptap's own `textDirection` option would store `dir` in the JSON (T056).
 */
export const AutoDirection = Extension.create({
  name: "autoDirection",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("autoDirection"),
        props: {
          decorations(state) {
            const decorations: Decoration[] = [];
            state.doc.descendants((node, pos) => {
              if (node.isTextblock) {
                decorations.push(Decoration.node(pos, pos + node.nodeSize, { dir: "auto" }));
              }
            });
            return DecorationSet.create(state.doc, decorations);
          },
        },
      }),
    ];
  },
});

const ORDERED_LIST_TYPES = new Set(["1", "a", "A", "i", "I"]);
const LANGUAGE_RE = /^[A-Za-z0-9_+#.-]{1,32}$/;
const LINK_REL = "noopener noreferrer nofollow";
const MAX_SHORT_TEXT = 200;

function clip(value: unknown): string | null {
  return typeof value === "string" && value !== ""
    ? [...value].slice(0, MAX_SHORT_TEXT).join("")
    : null;
}

/**
 * Keeps attribute values inside the server allow-list (US2 review). Pasted HTML can carry
 * values the schema keeps but the server refuses (`<ol start="-1" type="disc">`, a code
 * language like `js{1,3}`, a link `class`, an over-long title or alt), which would make the
 * whole note unsavable. After every change they are normalized to safe values.
 */
export const AllowListGuard = Extension.create({
  name: "allowListGuard",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("allowListGuard"),
        appendTransaction(transactions, oldState, state) {
          if (!transactions.some((t) => t.docChanged)) return null;
          // Only the changed part is checked, so typing in a large note stays cheap. Every
          // source of change is covered: paste and drop, but also input rules (typing
          // "2000000. " starts a list at 2,000,000), US2 review rounds 2 and 3.
          const from = oldState.doc.content.findDiffStart(state.doc.content);
          if (from === null) return null;
          const diffEnd = oldState.doc.content.findDiffEnd(state.doc.content);
          const to = Math.min(
            state.doc.content.size,
            Math.max(from, diffEnd ? diffEnd.b : state.doc.content.size),
          );
          const tr = state.tr;
          // Removing the last block leaves `from` at the end of the document: nothing to check.
          const end = Math.min(state.doc.content.size, Math.max(from + 1, to));
          if (from >= end) return null;
          state.doc.nodesBetween(from, end, (node, pos) => {
            const name = node.type.name;
            if (name === "orderedList") {
              const { start, type } = node.attrs as { start: unknown; type: unknown };
              const okStart =
                typeof start === "number" &&
                Number.isInteger(start) &&
                start >= 0 &&
                start <= 1_000_000;
              const okType =
                type === null || (typeof type === "string" && ORDERED_LIST_TYPES.has(type));
              if (!okStart || !okType) {
                tr.setNodeMarkup(pos, undefined, {
                  ...node.attrs,
                  start: okStart ? start : 1,
                  type: okType ? type : null,
                });
              }
            } else if (name === "codeBlock") {
              const { language } = node.attrs as { language: unknown };
              if (
                language !== null &&
                !(typeof language === "string" && LANGUAGE_RE.test(language))
              ) {
                tr.setNodeMarkup(pos, undefined, { ...node.attrs, language: null });
              }
            } else if (name === "image") {
              const { alt } = node.attrs as { alt: unknown };
              if (typeof alt === "string" && [...alt].length > MAX_SHORT_TEXT) {
                tr.setNodeMarkup(pos, undefined, { ...node.attrs, alt: clip(alt) });
              }
            } else if (node.isText) {
              for (const mark of node.marks) {
                if (mark.type.name !== "link") continue;
                const attrs = mark.attrs as Record<string, unknown>;
                const safe: Record<string, unknown> = {
                  ...attrs,
                  class: null,
                  title: clip(attrs.title),
                  target: "_blank",
                  rel: LINK_REL,
                };
                if (Object.keys(safe).some((k) => safe[k] !== attrs[k])) {
                  tr.addMark(pos, pos + node.nodeSize, mark.type.create(safe));
                }
              }
            }
          });
          return tr.docChanged ? tr : null;
        },
      }),
    ];
  },
});

export function editorExtensions() {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      link: {
        autolink: true,
        openOnClick: false,
        defaultProtocol: "https",
        isAllowedUri: (url) => isAllowedHref(url),
        HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" },
      },
      // It appends an empty paragraph after a final heading or list, so a freshly loaded note
      // would differ from its saved JSON and look "unsaved".
      trailingNode: false,
    }),
    ImageNode,
    FileAttachmentNode,
    AutoDirection,
    AllowListGuard,
  ];
}
