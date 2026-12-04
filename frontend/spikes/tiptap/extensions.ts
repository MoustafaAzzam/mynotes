/**
 * T056 spike — Tiptap 3 configuration matching the research R6 allow-list.
 *
 * Allowed: paragraph, heading 1–3, bold, italic, underline, inline code, link, bullet/ordered
 * list, list item, blockquote, hard break, history, plus custom `image` and `fileAttachment`
 * nodes whose only attributes are `attachmentId` (+ `alt` for images). Disabled from
 * StarterKit: code block, horizontal rule, strike.
 */
import { Extension, mergeAttributes, Node } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import StarterKit from "@tiptap/starter-kit";

export const LINK_PROTOCOLS = ["http", "https", "mailto"] as const;

export function isAllowedHref(href: string): boolean {
  try {
    const url = new URL(href);
    return (LINK_PROTOCOLS as readonly string[]).includes(url.protocol.replace(/:$/, ""));
  } catch {
    return false;
  }
}

/** Only `[data-attachment-id]` elements become these nodes: a pasted `<img src>` is dropped. */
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
    return ["figure", mergeAttributes({ "data-type": "image" }, HTMLAttributes)];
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
    return ["div", mergeAttributes({ "data-type": "file-attachment" }, HTMLAttributes)];
  },
});

/**
 * `dir="auto"` on every text block, for Arabic/mixed text, as a view-only decoration.
 * Tiptap's own `textDirection: "auto"` stores `dir` in every node's JSON instead.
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

export function spikeExtensions() {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      codeBlock: false,
      horizontalRule: false,
      strike: false,
      link: {
        autolink: true,
        openOnClick: false,
        defaultProtocol: "https",
        isAllowedUri: (url) => isAllowedHref(url),
        HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" },
      },
    }),
    ImageNode,
    FileAttachmentNode,
    AutoDirection,
  ];
}

/** Node and mark types the server allow-list accepts (research R6). */
export const ALLOWED_NODES = new Set([
  "doc",
  "paragraph",
  "text",
  "heading",
  "bulletList",
  "orderedList",
  "listItem",
  "blockquote",
  "hardBreak",
  "image",
  "fileAttachment",
]);
export const ALLOWED_MARKS = new Set(["bold", "italic", "underline", "code", "link"]);
