/**
 * Putting attachments into the note body and taking them out again (US5).
 */
import type { Editor } from "@tiptap/core";

import type { Attachment } from "@/lib/api/attachments";

/** Inserts an image (images) or file card (other files) after the cursor's block. */
export function insertAttachmentNode(editor: Editor, attachment: Attachment): void {
  const node = attachment.is_image
    ? { type: "image", attrs: { attachmentId: attachment.id, alt: "" } }
    : { type: "fileAttachment", attrs: { attachmentId: attachment.id } };
  const { selection, doc } = editor.state;
  // After the block holding the cursor, so a paragraph is never split in two.
  const at =
    selection.$to.depth > 0 ? selection.$to.after(1) : Math.min(selection.to, doc.content.size);
  editor.chain().insertContentAt(at, node).run();
}

/**
 * Removes every node that shows this attachment. Not added to the undo history: once removed
 * from the note the file may be discarded, and Undo must not bring back a node for it.
 */
export function removeAttachmentNodes(editor: Editor, attachmentId: string): void {
  const { state } = editor;
  const ranges: Array<[number, number]> = [];
  state.doc.descendants((node, pos) => {
    if (
      (node.type.name === "image" || node.type.name === "fileAttachment") &&
      node.attrs.attachmentId === attachmentId
    ) {
      ranges.push([pos, pos + node.nodeSize]);
    }
  });
  if (ranges.length === 0) return;
  const tr = state.tr;
  for (const [from, to] of ranges.reverse()) tr.delete(from, to);
  tr.setMeta("addToHistory", false);
  editor.view.dispatch(tr);
}

/** How many image/file nodes a ProseMirror JSON document holds. */
export function countAttachmentNodes(node: {
  type?: string;
  content?: readonly unknown[];
}): number {
  const own = node.type === "image" || node.type === "fileAttachment" ? 1 : 0;
  return (node.content ?? []).reduce<number>(
    (sum, child) => sum + countAttachmentNodes(child as { type?: string; content?: unknown[] }),
    own,
  );
}
