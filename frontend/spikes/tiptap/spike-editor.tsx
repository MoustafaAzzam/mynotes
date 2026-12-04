"use client";

/**
 * T056 spike editor: Tiptap 3 in a client component (loaded with `next/dynamic` and
 * `ssr: false` by its route), with an accessible toolbar (`role="toolbar"`, labelled toggle
 * buttons with `aria-pressed`, roving tabindex with arrow keys) and automatic text direction
 * for Arabic/mixed input.
 */
import type { JSONContent } from "@tiptap/core";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { type KeyboardEvent, useRef } from "react";

import { spikeExtensions } from "./extensions";

interface Props {
  initialContent?: JSONContent;
  onChange?: (json: JSONContent) => void;
}

const BUTTONS = [
  { name: "bold", label: "Bold", run: (c: Chain) => c.toggleBold() },
  { name: "italic", label: "Italic", run: (c: Chain) => c.toggleItalic() },
  { name: "underline", label: "Underline", run: (c: Chain) => c.toggleUnderline() },
  { name: "bulletList", label: "Bulleted list", run: (c: Chain) => c.toggleBulletList() },
  { name: "orderedList", label: "Numbered list", run: (c: Chain) => c.toggleOrderedList() },
] as const;

type Chain = ReturnType<NonNullable<ReturnType<typeof useEditor>>["chain"]>;

export function SpikeEditor({ initialContent, onChange }: Props) {
  const editor = useEditor({
    extensions: spikeExtensions(),
    content: initialContent,
    // Next.js renders client components on the server too; Tiptap must not render there.
    immediatelyRender: false,
    editorProps: {
      attributes: {
        "aria-label": "Note content",
        "aria-multiline": "true",
        role: "textbox",
        class: "min-h-40 rounded-md border p-3 focus-visible:outline-none",
      },
    },
    onUpdate: ({ editor: e }) => onChange?.(e.getJSON()),
  });

  const active = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      Object.fromEntries(BUTTONS.map((b) => [b.name, e?.isActive(b.name) ?? false])),
  });

  const toolbar = useRef<HTMLDivElement>(null);
  function onToolbarKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    const buttons = Array.from(toolbar.current?.querySelectorAll("button") ?? []);
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      buttons[(index + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length];
    buttons.forEach((b) => (b.tabIndex = b === next ? 0 : -1));
    next?.focus();
    event.preventDefault();
  }

  return (
    <div className="grid gap-2">
      <div
        ref={toolbar}
        role="toolbar"
        aria-label="Formatting"
        aria-controls="spike-editor"
        onKeyDown={onToolbarKey}
        className="flex gap-1"
      >
        {BUTTONS.map((b, i) => (
          <button
            key={b.name}
            type="button"
            aria-label={b.label}
            aria-pressed={active?.[b.name] ?? false}
            tabIndex={i === 0 ? 0 : -1}
            disabled={!editor}
            onClick={() => editor && b.run(editor.chain().focus()).run()}
            className="rounded border px-2 py-1 text-sm aria-pressed:bg-muted"
          >
            {b.label}
          </button>
        ))}
      </div>
      <EditorContent id="spike-editor" editor={editor} />
    </div>
  );
}
