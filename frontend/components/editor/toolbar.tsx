"use client";

/**
 * Formatting toolbar (T075; T056 accessibility check): `role="toolbar"` with a label, labelled
 * toggle buttons with `aria-pressed`, and one tab stop with arrow-key movement (roving
 * tabindex), as in the WAI-ARIA toolbar pattern.
 */
import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import {
  Bold,
  Code,
  Heading2,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  type LucideIcon,
  Quote,
  Strikethrough,
  Underline,
} from "lucide-react";
import { type KeyboardEvent, useRef, useState } from "react";

import { isAllowedHref } from "@/lib/editor/extensions";
import { cn } from "@/lib/utils";

interface ToolbarButton {
  name: string;
  label: string;
  icon: LucideIcon;
  isActive: (e: Editor) => boolean;
  run: (e: Editor) => void;
}

const BUTTONS: ToolbarButton[] = [
  {
    name: "bold",
    label: "Bold",
    icon: Bold,
    isActive: (e) => e.isActive("bold"),
    run: (e) => e.chain().focus().toggleBold().run(),
  },
  {
    name: "italic",
    label: "Italic",
    icon: Italic,
    isActive: (e) => e.isActive("italic"),
    run: (e) => e.chain().focus().toggleItalic().run(),
  },
  {
    name: "underline",
    label: "Underline",
    icon: Underline,
    isActive: (e) => e.isActive("underline"),
    run: (e) => e.chain().focus().toggleUnderline().run(),
  },
  {
    name: "strike",
    label: "Strikethrough",
    icon: Strikethrough,
    isActive: (e) => e.isActive("strike"),
    run: (e) => e.chain().focus().toggleStrike().run(),
  },
  {
    name: "code",
    label: "Code",
    icon: Code,
    isActive: (e) => e.isActive("code"),
    run: (e) => e.chain().focus().toggleCode().run(),
  },
  {
    name: "heading",
    label: "Heading",
    icon: Heading2,
    isActive: (e) => e.isActive("heading", { level: 2 }),
    run: (e) => e.chain().focus().toggleHeading({ level: 2 }).run(),
  },
  {
    name: "bulletList",
    label: "Bulleted list",
    icon: List,
    isActive: (e) => e.isActive("bulletList"),
    run: (e) => e.chain().focus().toggleBulletList().run(),
  },
  {
    name: "orderedList",
    label: "Numbered list",
    icon: ListOrdered,
    isActive: (e) => e.isActive("orderedList"),
    run: (e) => e.chain().focus().toggleOrderedList().run(),
  },
  {
    name: "blockquote",
    label: "Quote",
    icon: Quote,
    isActive: (e) => e.isActive("blockquote"),
    run: (e) => e.chain().focus().toggleBlockquote().run(),
  },
  {
    name: "link",
    label: "Link",
    icon: LinkIcon,
    isActive: (e) => e.isActive("link"),
    run: (e) => {
      if (e.isActive("link")) {
        e.chain().focus().extendMarkRange("link").unsetLink().run();
        return;
      }
      const href = window.prompt("Link address (https://…)")?.trim();
      if (!href) return;
      const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(href) ? href : `https://${href}`;
      if (!isAllowedHref(withScheme)) {
        window.alert("Only web (http, https) and email (mailto) links are allowed.");
        return;
      }
      e.chain().focus().extendMarkRange("link").setLink({ href: withScheme }).run();
    },
  },
];

export function EditorToolbar({ editor, controls }: { editor: Editor | null; controls: string }) {
  const active = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      Object.fromEntries(BUTTONS.map((b) => [b.name, e ? b.isActive(e) : false])),
  });
  const [focusIndex, setFocusIndex] = useState(0);
  const toolbar = useRef<HTMLDivElement>(null);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const keys: Record<string, (i: number) => number> = {
      ArrowRight: (i) => (i + 1) % BUTTONS.length,
      ArrowLeft: (i) => (i - 1 + BUTTONS.length) % BUTTONS.length,
      Home: () => 0,
      End: () => BUTTONS.length - 1,
    };
    const move = keys[event.key];
    if (!move) return;
    event.preventDefault();
    const next = move(focusIndex);
    setFocusIndex(next);
    toolbar.current?.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
  }

  return (
    <div
      ref={toolbar}
      role="toolbar"
      aria-label="Formatting"
      aria-controls={controls}
      onKeyDown={onKeyDown}
      className="flex flex-wrap gap-0.5 border-b p-1"
    >
      {BUTTONS.map((b, i) => {
        const Icon = b.icon;
        const pressed = active?.[b.name] ?? false;
        return (
          <button
            key={b.name}
            type="button"
            aria-label={b.label}
            title={b.label}
            aria-pressed={pressed}
            tabIndex={i === focusIndex ? 0 : -1}
            disabled={!editor}
            onFocus={() => setFocusIndex(i)}
            // A mouse click must not take focus from the text: the selection and typing
            // continue in the editor. Keyboard users still reach the toolbar with Tab.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => editor && b.run(editor)}
            className={cn(
              "inline-flex size-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
              pressed && "bg-accent text-accent-foreground",
            )}
          >
            <Icon className="size-4" aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}
