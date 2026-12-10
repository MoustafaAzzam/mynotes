"use client";

/**
 * The note body: Tiptap with the allow-listed schema and the formatting toolbar (T075).
 * It reports every change as ProseMirror JSON; the stored format is never HTML (R6).
 * `revision` changes when the content is replaced from outside (Load latest).
 */
import type { Editor, JSONContent } from "@tiptap/core";
import { EditorContent, useEditor } from "@tiptap/react";
import { useEffect, useRef } from "react";

import { EditorToolbar } from "@/components/editor/toolbar";
import { countAttachmentNodes } from "@/lib/editor/attachment-nodes";
import { reactEditorExtensions } from "@/lib/editor/react-extensions";
import { cn } from "@/lib/utils";

const EDITOR_ID = "note-content";

export function RichTextEditor({
  content,
  revision,
  onChange,
  invalid,
  describedBy,
  onEditor,
  isKnownAttachment,
}: {
  content: JSONContent;
  revision: number;
  onChange: (content: JSONContent) => void;
  invalid: boolean;
  describedBy?: string;
  /** The Tiptap editor once it exists (null when it goes away): for inserting attachments. */
  onEditor?: (editor: Editor | null) => void;
  /** Image and file nodes whose id this rejects are removed (pasted, or undone back). */
  isKnownAttachment?: (id: string) => boolean;
}) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // Tiptap's React hook re-applies these options on every render, so the accessibility
  // attributes stay in step with `invalid` and `describedBy`.
  const editor = useEditor({
    extensions: reactEditorExtensions({ isKnownAttachment }),
    content,
    // Never render the editor on the server (the screen is also loaded with ssr: false).
    immediatelyRender: false,
    editorProps: {
      attributes: {
        id: EDITOR_ID,
        role: "textbox",
        "aria-label": "Note content",
        "aria-multiline": "true",
        "aria-invalid": invalid ? "true" : "false",
        ...(describedBy ? { "aria-describedby": describedBy } : {}),
        class:
          "prose-note min-h-[40vh] px-3 py-3 text-base leading-relaxed focus-visible:outline-none",
      },
    },
    onUpdate: ({ editor: e }) => onChangeRef.current(e.getJSON()),
  });

  const onEditorRef = useRef(onEditor);
  onEditorRef.current = onEditor;
  useEffect(() => {
    onEditorRef.current?.(editor ?? null);
    return () => onEditorRef.current?.(null);
  }, [editor]);

  // Replace the content when asked to (not on every keystroke: the editor owns typing).
  const lastRevision = useRef(revision);
  useEffect(() => {
    if (!editor || revision === lastRevision.current) return;
    lastRevision.current = revision;
    editor.commands.setContent(content, { emitUpdate: false });
    // The attachment guard may have dropped nodes for files that are not on the note. Those
    // edits emit no update, so report them, or the draft would keep nodes the user no longer
    // sees (US5 review round 2).
    const after = editor.getJSON();
    if (countAttachmentNodes(after) < countAttachmentNodes(content)) onChangeRef.current(after);
  }, [editor, revision, content]);

  return (
    <div
      className={cn(
        "rounded-md border bg-background focus-within:ring-2 focus-within:ring-ring",
        invalid && "border-destructive",
      )}
    >
      <EditorToolbar editor={editor} controls={EDITOR_ID} />
      <EditorContent editor={editor} />
    </div>
  );
}
