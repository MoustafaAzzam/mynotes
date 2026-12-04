/**
 * Plain text and blank detection for note content (T072; research R6; FR-NOTE-06).
 * Mirrors the server's `derive_text()` / `is_blank()` (backend/app/core/richtext.py) for
 * immediate feedback; the server stays authoritative.
 */
import type { JSONContent } from "@tiptap/core";

export const EMPTY_DOC: JSONContent = { type: "doc", content: [{ type: "paragraph" }] };

const TEXT_BLOCKS = new Set(["paragraph", "heading", "codeBlock"]);
// Zero-width space/joiners, word joiner and BOM do not count as content.
const INVISIBLE = new RegExp(
  `[${[0x200b, 0x200c, 0x200d, 0x2060, 0xfeff].map((c) => String.fromCharCode(c)).join("")}]`,
  "g",
);

function collect(node: JSONContent, lines: string[], current: string[]): void {
  if (node.type === "text") {
    current.push(node.text ?? "");
    return;
  }
  if (node.type === "hardBreak") {
    current.push("\n");
    return;
  }
  const children = node.content ?? [];
  if (node.type && TEXT_BLOCKS.has(node.type)) {
    const line: string[] = [];
    for (const child of children) collect(child, lines, line);
    lines.push(line.join(""));
    return;
  }
  for (const child of children) collect(child, lines, current);
}

/** One line per text block, hard breaks as newlines; attachments and empty blocks skipped. */
export function plainText(doc: JSONContent): string {
  const lines: string[] = [];
  collect(doc, lines, []);
  return lines
    .filter((line) => line.trim() !== "")
    .join("\n")
    .trim();
}

/** True when the document has no visible text. */
export function isBlankDoc(doc: JSONContent): boolean {
  return plainText(doc).replace(INVISIBLE, "").trim() === "";
}

/** True when a title has no visible characters. */
export function isBlankText(value: string): boolean {
  return value.replace(INVISIBLE, "").trim() === "";
}
