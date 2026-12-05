"use client";

/**
 * Note editor state (T074; frontend-spec §6; data-model "Note editor"; research R7).
 *
 * The draft (title, content, pin, color, tags, attachment ids) is kept apart from the last
 * persisted baseline; `dirty` = draft ≠ baseline, so undoing back to the baseline is `clean`
 * again. Nothing is saved except by `save()` (no autosave). Status:
 *
 *   clean ─edit─▶ dirty ─save─▶ saving ─2xx─▶ saved
 *                               ├─ network / 5xx / 429 ─▶ error   (draft kept; Retry = save)
 *                               ├─ 409 ─▶ conflict  (Load latest | Use my version | Copy my text)
 *                               ├─ 404 ─▶ deletedElsewhere overlay (draft kept for copying)
 *                               └─ 401 ─▶ session-expired dialog (app-wide); back to dirty
 *
 * "Saved" is shown only when the last 2xx was for exactly the current draft (ui-states rule).
 */
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import type { JSONContent } from "@tiptap/core";
import { useCallback, useMemo, useReducer, useRef } from "react";

import { ApiError } from "@/lib/api/client";
import { type Note, noteKeys, notesApi } from "@/lib/api/notes";
import { tagKeys } from "@/lib/api/tags";
import type { NoteColor } from "@/lib/note-colors";
import { rememberSave, recentSave } from "@/lib/notes/recent-saves";
import {
  draftFromNote,
  draftsEqual,
  draftToBody,
  emptyDraft,
  FIELD_MESSAGES,
  type FieldErrors,
  type NoteDraft,
  validateDraft,
} from "@/lib/notes/draft";

export type EditorStatus = "clean" | "dirty" | "saving" | "saved" | "error" | "conflict";

interface State {
  noteId: string | null;
  version: number | null;
  baseline: NoteDraft;
  draft: NoteDraft;
  saving: boolean;
  error: ApiError | null;
  serverErrors: FieldErrors;
  conflict: Note | null;
  deletedElsewhere: boolean;
  savedAt: number | null;
  createdAt: string | null;
  updatedAt: string | null;
  /** Bumped when the content is replaced from outside the editor (Load latest). */
  contentRevision: number;
  /** Tag names seen on this note's server versions, so a chip has a name even when the tag
   * list doesn't (not loaded yet, or the tag was just deleted). */
  tagNames: Record<string, string>;
}

function withTagNames(names: Record<string, string>, note: Note): Record<string, string> {
  return { ...names, ...Object.fromEntries(note.tags.map((t) => [t.id, t.name])) };
}

type Action =
  | { type: "edit"; patch: Partial<NoteDraft> }
  | { type: "saveStart" }
  | { type: "saved"; note: Note; sent: NoteDraft }
  | { type: "failed"; error: ApiError }
  | { type: "invalid"; errors: FieldErrors }
  | { type: "interrupted" }
  | { type: "conflict"; latest: Note }
  | { type: "deletedElsewhere" }
  | { type: "loadLatest" }
  | { type: "useMine" };

function initialState(note: Note | null): State {
  const baseline = note ? draftFromNote(note) : emptyDraft();
  return {
    noteId: note?.id ?? null,
    version: note?.version ?? null,
    baseline,
    draft: baseline,
    saving: false,
    error: null,
    serverErrors: {},
    conflict: null,
    deletedElsewhere: false,
    savedAt: note ? recentSave(note.id) : null,
    createdAt: note?.created_at ?? null,
    updatedAt: note?.updated_at ?? null,
    contentRevision: 0,
    tagNames: note ? withTagNames({}, note) : {},
  };
}

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "edit": {
      const serverErrors = { ...state.serverErrors };
      if ("title" in action.patch) delete serverErrors.title;
      if ("content" in action.patch) delete serverErrors.content;
      return { ...state, draft: { ...state.draft, ...action.patch }, serverErrors };
    }
    case "saveStart":
      return { ...state, saving: true, error: null, serverErrors: {} };
    case "saved": {
      const baseline = draftFromNote(action.note);
      // Unchanged while saving: adopt the server's normalized title (NFC, trimmed) so the
      // draft equals what was stored. Edited meanwhile: keep the edits; they stay unsaved.
      const draft =
        state.draft === action.sent ? { ...action.sent, title: action.note.title } : state.draft;
      return {
        ...state,
        noteId: action.note.id,
        version: action.note.version,
        baseline,
        draft,
        saving: false,
        error: null,
        savedAt: Date.now(),
        createdAt: action.note.created_at,
        updatedAt: action.note.updated_at,
        tagNames: withTagNames(state.tagNames, action.note),
      };
    }
    case "failed":
      return { ...state, saving: false, error: action.error };
    case "invalid":
      return { ...state, saving: false, serverErrors: action.errors };
    case "interrupted":
      return { ...state, saving: false };
    case "conflict":
      return {
        ...state,
        saving: false,
        conflict: action.latest,
        tagNames: withTagNames(state.tagNames, action.latest),
      };
    case "deletedElsewhere":
      return { ...state, saving: false, deletedElsewhere: true };
    case "loadLatest": {
      if (!state.conflict) return state;
      const latest = draftFromNote(state.conflict);
      return {
        ...state,
        version: state.conflict.version,
        baseline: latest,
        draft: latest,
        conflict: null,
        error: null,
        savedAt: null,
        createdAt: state.conflict.created_at,
        updatedAt: state.conflict.updated_at,
        contentRevision: state.contentRevision + 1,
      };
    }
    case "useMine": {
      if (!state.conflict) return state;
      // Rebase onto the server's current version: the next Save overwrites it deliberately.
      return {
        ...state,
        version: state.conflict.version,
        baseline: draftFromNote(state.conflict),
        conflict: null,
        error: null,
        savedAt: null,
        updatedAt: state.conflict.updated_at,
      };
    }
  }
}

function fieldErrorsFrom(error: ApiError): FieldErrors {
  if (error.status === 413) return { content: FIELD_MESSAGES.contentTooLarge };
  const errors: FieldErrors = {};
  for (const field of error.fields) {
    const name = field.field.split(".")[0];
    if (name === "title" && !errors.title)
      errors.title = field.message || FIELD_MESSAGES.titleRequired;
    if (name === "content" && !errors.content) {
      errors.content = field.message || FIELD_MESSAGES.contentRequired;
    }
  }
  return errors;
}

/** A 404 about a tag in the draft (deleted elsewhere), not about the note (US3 review). */
export function isMissingTag(error: ApiError): boolean {
  return error.kind === "notFound" && error.details.field === "tag_ids";
}

function asApiError(error: unknown): ApiError {
  return error instanceof ApiError
    ? error
    : new ApiError({ kind: "service", status: 0, message: "Unexpected error" });
}

export interface NoteEditor {
  noteId: string | null;
  version: number | null;
  draft: NoteDraft;
  status: EditorStatus;
  isDirty: boolean;
  canSave: boolean;
  /** Field messages to show (client checks while dirty, plus the server's 422 details). */
  fieldErrors: FieldErrors;
  error: ApiError | null;
  conflict: Note | null;
  deletedElsewhere: boolean;
  savedAt: number | null;
  createdAt: string | null;
  updatedAt: string | null;
  contentRevision: number;
  setTitle(title: string): void;
  setContent(content: JSONContent): void;
  setPinned(isPinned: boolean): void;
  setColor(color: NoteColor | null): void;
  setTagIds(tagIds: string[]): void;
  /** Names of the tags on the last persisted note, by id. */
  tagNames: Record<string, string>;
  save(): Promise<void>;
  loadLatest(): void;
  useMine(): void;
}

/**
 * Stores a note the editor got from the server. A GET still in flight (the open-time refetch)
 * is cancelled first, and an older version never replaces a newer one, so a slow response
 * can't put an outdated copy in the cache (US2 review).
 */
async function putInCache(queryClient: QueryClient, note: Note): Promise<void> {
  const key = noteKeys.detail(note.id);
  await queryClient.cancelQueries({ queryKey: key });
  queryClient.setQueryData<Note>(key, (cached) =>
    cached && cached.version > note.version ? cached : note,
  );
}

export function useNoteEditor({ note = null }: { note?: Note | null } = {}): NoteEditor {
  const queryClient = useQueryClient();
  const [state, dispatch] = useReducer(reducer, note, initialState);
  const stateRef = useRef(state);
  stateRef.current = state;
  // Set synchronously, so a double Ctrl+S before the next render cannot send two saves.
  const inFlight = useRef(false);

  const isDirty = !draftsEqual(state.draft, state.baseline);
  const clientErrors = useMemo(() => validateDraft(state.draft), [state.draft]);
  const fieldErrors = isDirty ? { ...clientErrors, ...state.serverErrors } : {};
  const blocked = state.saving || state.conflict !== null || state.deletedElsewhere;
  const canSave = !blocked && isDirty && !clientErrors.title && !clientErrors.content;

  let status: EditorStatus;
  if (state.conflict) status = "conflict";
  else if (state.saving) status = "saving";
  else if (state.error && isDirty) status = "error";
  else if (isDirty) status = "dirty";
  else status = state.savedAt !== null ? "saved" : "clean";

  const save = useCallback(async () => {
    const current = stateRef.current;
    const dirty = !draftsEqual(current.draft, current.baseline);
    const errors = validateDraft(current.draft);
    if (
      inFlight.current ||
      current.saving ||
      current.conflict ||
      current.deletedElsewhere ||
      !dirty ||
      errors.title ||
      errors.content
    ) {
      return;
    }
    const sent = current.draft;
    const body = draftToBody(sent);
    inFlight.current = true;
    dispatch({ type: "saveStart" });
    try {
      const saved =
        current.noteId && current.version !== null
          ? await notesApi.save(current.noteId, current.version, body)
          : await notesApi.create(body);
      dispatch({ type: "saved", note: saved, sent });
      rememberSave(saved.id, Date.now());
      void putInCache(queryClient, saved); // not awaited: Save is usable again at once
      void queryClient.invalidateQueries({ queryKey: noteKeys.list() });
    } catch (caught) {
      const error = asApiError(caught);
      if (error.kind === "conflict" && current.noteId) {
        try {
          const latest = await notesApi.get(current.noteId);
          void putInCache(queryClient, latest);
          dispatch({ type: "conflict", latest });
        } catch (reloadError) {
          const reload = asApiError(reloadError);
          dispatch(
            reload.kind === "notFound"
              ? { type: "deletedElsewhere" }
              : { type: "failed", error: reload },
          );
        }
      } else if (error.kind === "notFound" && current.noteId && !isMissingTag(error)) {
        dispatch({ type: "deletedElsewhere" });
      } else if (isMissingTag(error)) {
        // The tag was deleted elsewhere: reload the tags so the picker marks which one.
        void queryClient.invalidateQueries({ queryKey: tagKeys.all });
        dispatch({ type: "failed", error });
      } else if (error.kind === "validation") {
        const errors = fieldErrorsFrom(error);
        // A rejection that can't be shown next to a field still has to be visible.
        dispatch(
          errors.title || errors.content ? { type: "invalid", errors } : { type: "failed", error },
        );
      } else if (error.kind === "sessionExpired" || error.kind === "accountDeleted") {
        // The session dialog takes over; the draft stays as it was (unsaved).
        dispatch({ type: "interrupted" });
      } else {
        dispatch({ type: "failed", error });
      }
    } finally {
      inFlight.current = false;
    }
  }, [queryClient]);

  const edit = useCallback((patch: Partial<NoteDraft>) => dispatch({ type: "edit", patch }), []);

  return {
    noteId: state.noteId,
    version: state.version,
    draft: state.draft,
    status,
    isDirty,
    canSave,
    fieldErrors,
    error: state.error,
    conflict: state.conflict,
    deletedElsewhere: state.deletedElsewhere,
    savedAt: state.savedAt,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
    contentRevision: state.contentRevision,
    setTitle: useCallback((title: string) => edit({ title }), [edit]),
    setContent: useCallback((content: JSONContent) => edit({ content }), [edit]),
    setPinned: useCallback((isPinned: boolean) => edit({ isPinned }), [edit]),
    setColor: useCallback((color: NoteColor | null) => edit({ color }), [edit]),
    setTagIds: useCallback((tagIds: string[]) => edit({ tagIds }), [edit]),
    tagNames: state.tagNames,
    save,
    loadLatest: useCallback(() => dispatch({ type: "loadLatest" }), []),
    useMine: useCallback(() => dispatch({ type: "useMine" }), []),
  };
}
