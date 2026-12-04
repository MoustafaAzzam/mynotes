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

/** Absolute http(s) URLs with a host, and mailto: addresses (mirrors the server check). */
export function isAllowedHref(href: string): boolean {
  if (!href || /[\x00-\x20\x7f]/.test(href)) return false;
  try {
    const url = new URL(href);
    const scheme = url.protocol.replace(/:$/, "");
    if (!(LINK_PROTOCOLS as readonly string[]).includes(scheme)) return false;
    return scheme === "mailto" ? url.pathname.length > 0 : url.hostname.length > 0;
  } catch {
    return false;
  }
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
  ];
}
