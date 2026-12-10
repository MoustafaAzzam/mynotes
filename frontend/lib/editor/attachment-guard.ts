/**
 * Keeps the note body in step with the note's file list (US5 review). An image or file node
 * whose attachment is not on this note is removed as soon as it appears: pasted from another
 * note, or brought back by Undo after its file was removed. Such a node could never be saved
 * (the API needs every node's file in `attachment_ids`) and would only show "not available".
 */
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";

export interface AttachmentGuardOptions {
  /** Whether this attachment id belongs to the note's draft right now. */
  isKnown: (attachmentId: string) => boolean;
}

export const AttachmentGuard = Extension.create<AttachmentGuardOptions>({
  name: "attachmentGuard",
  addOptions() {
    return { isKnown: () => true };
  },
  addProseMirrorPlugins() {
    const { isKnown } = this.options;
    return [
      new Plugin({
        key: new PluginKey("attachmentGuard"),
        appendTransaction(transactions, _old, state) {
          if (!transactions.some((t) => t.docChanged)) return null;
          const ranges: Array<[number, number]> = [];
          state.doc.descendants((node, pos) => {
            const name = node.type.name;
            if (name !== "image" && name !== "fileAttachment") return;
            const id = node.attrs.attachmentId as unknown;
            if (typeof id !== "string" || !isKnown(id)) ranges.push([pos, pos + node.nodeSize]);
          });
          if (ranges.length === 0) return null;
          const tr = state.tr;
          for (const [from, to] of ranges.reverse()) tr.delete(from, to);
          return tr.setMeta("addToHistory", false);
        },
      }),
    ];
  },
});
