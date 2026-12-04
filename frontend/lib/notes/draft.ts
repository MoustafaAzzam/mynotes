/**
 * The note editor's draft: everything a Save sends (research R7; data-model "Note editor").
 * The draft is compared with the last persisted baseline to decide `dirty`.
 */
import type { JSONContent } from "@tiptap/core";

import type { Note, NoteSave } from "@/lib/api/notes";
import { EMPTY_DOC, isBlankDoc, isBlankText, plainText } from "@/lib/editor/blank";
import type { NoteColor } from "@/lib/note-colors";

export const TITLE_MAX = 200;
/** Server cap on document nesting (backend/app/core/richtext.py MAX_DEPTH; doc = level 1). */
export const MAX_DEPTH = 20;
const BLANK_LINE = String.fromCharCode(10, 10);

export interface NoteDraft {
  title: string;
  content: JSONContent;
  isPinned: boolean;
  color: NoteColor | null;
  tagIds: string[];
  attachmentIds: string[];
}

export interface FieldErrors {
  title?: string;
  content?: string;
}

export const FIELD_MESSAGES = {
  titleRequired: "Title is required",
  titleTooLong: `Title can be at most ${TITLE_MAX} characters`,
  contentRequired: "Content is required",
  contentTooLarge: "This note is too large to save (maximum 1 MB).",
  contentTooDeep: "Lists or quotes are nested too deeply. Reduce the nesting to save.",
} as const;

export function emptyDraft(): NoteDraft {
  return {
    title: "",
    content: EMPTY_DOC,
    isPinned: false,
    color: null,
    tagIds: [],
    attachmentIds: [],
  };
}

export function draftFromNote(note: Note): NoteDraft {
  return {
    title: note.title,
    content: note.content as JSONContent,
    isPinned: note.is_pinned,
    color: note.color,
    tagIds: note.tags.map((t) => t.id),
    attachmentIds: note.attachments.map((a) => a.id),
  };
}

export function draftToBody(draft: NoteDraft): NoteSave {
  return {
    title: draft.title.normalize("NFC").trim(),
    content: draft.content as NoteSave["content"],
    is_pinned: draft.isPinned,
    color: draft.color,
    tag_ids: draft.tagIds,
    attachment_ids: draft.attachmentIds,
  };
}

/** Deep equality that ignores object key order (Postgres `jsonb` reorders keys). */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => jsonEqual(item, b[i]))
    );
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
    const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
    return (
      ka.length === kb.length &&
      ka.every((k) =>
        jsonEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
      )
    );
  }
  return false;
}

function sameSet(a: string[], b: string[]): boolean {
  return a.length === b.length && [...a].sort().join() === [...b].sort().join();
}

export function draftsEqual(a: NoteDraft, b: NoteDraft): boolean {
  return (
    a.title === b.title &&
    a.isPinned === b.isPinned &&
    a.color === b.color &&
    sameSet(a.tagIds, b.tagIds) &&
    sameSet(a.attachmentIds, b.attachmentIds) &&
    jsonEqual(a.content, b.content)
  );
}

/** Nesting depth, counted as the server does (the doc itself is level 1). */
export function docDepth(node: JSONContent): number {
  // A loop, not Math.max(...children): a huge paste can have more children than a function
  // call accepts as arguments (US2 review).
  let deepest = 0;
  for (const child of node.content ?? []) deepest = Math.max(deepest, docDepth(child));
  return 1 + deepest;
}

/** Client mirror of the server's title/content rules (FR-NOTE-06). */
export function validateDraft(draft: NoteDraft): FieldErrors {
  const errors: FieldErrors = {};
  const title = draft.title.normalize("NFC").trim();
  if (isBlankText(title)) errors.title = FIELD_MESSAGES.titleRequired;
  // Count code points, as the server does (an emoji is one character, not two).
  else if ([...title].length > TITLE_MAX) errors.title = FIELD_MESSAGES.titleTooLong;
  if (isBlankDoc(draft.content)) errors.content = FIELD_MESSAGES.contentRequired;
  else if (docDepth(draft.content) > MAX_DEPTH) errors.content = FIELD_MESSAGES.contentTooDeep;
  return errors;
}

/** "Copy my text": title, a blank line, then the plain text of the content. */
export function draftText(draft: NoteDraft): string {
  return [draft.title.trim(), plainText(draft.content)].filter(Boolean).join(BLANK_LINE);
}
