"use client";

/**
 * The editor's extensions with the React node views for attachments (T121). Kept apart from
 * `extensions.ts`, which plain (non-React) editors and tests use: the schema and the stored
 * JSON are the same either way.
 */
import { ReactNodeViewRenderer } from "@tiptap/react";

import { editorExtensions, FileAttachmentNode, ImageNode } from "@/lib/editor/extensions";
import { FileAttachmentNodeView } from "@/lib/editor/nodes/file-attachment-node";
import { ImageNodeView } from "@/lib/editor/nodes/image-node";

const ImageWithView = ImageNode.extend({
  addNodeView() {
    return ReactNodeViewRenderer(ImageNodeView);
  },
});

const FileAttachmentWithView = FileAttachmentNode.extend({
  addNodeView() {
    return ReactNodeViewRenderer(FileAttachmentNodeView);
  },
});

export function reactEditorExtensions() {
  return editorExtensions().map((extension) => {
    if (extension === ImageNode) return ImageWithView;
    if (extension === FileAttachmentNode) return FileAttachmentWithView;
    return extension;
  });
}
