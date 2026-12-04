"use client";

/**
 * The note editor screen (T075–T077; frontend-spec §6; ui-states #4–#11).
 * Loaded with `next/dynamic` and `ssr: false` (components/editor/note-screens.tsx).
 */
import { ArrowLeft, Loader2, Pin } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useId } from "react";
import { toast } from "sonner";

import { ConflictPanel } from "@/components/editor/conflict-panel";
import { DeletedElsewhereDialog } from "@/components/editor/deleted-elsewhere-dialog";
import { RichTextEditor } from "@/components/editor/rich-text-editor";
import { SaveStatus } from "@/components/editor/save-status";
import { DiscardChangesDialog } from "@/components/feedback/discard-changes-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ApiError } from "@/lib/api/client";
import type { Note } from "@/lib/api/notes";
import { useNoteEditor } from "@/lib/hooks/useNoteEditor";
import { useUnsavedChangesGuard } from "@/lib/hooks/useUnsavedChangesGuard";
import { isNoteColor, NOTE_COLORS } from "@/lib/note-colors";
import { draftText, TITLE_MAX } from "@/lib/notes/draft";
import { cn } from "@/lib/utils";

export const LIST_HREF = "/app";

function saveErrorReason(error: ApiError): string {
  switch (error.kind) {
    case "network":
      return "Check your connection, then try again. Your changes are still here.";
    case "rateLimited":
      return "Too many requests, try again shortly.";
    case "notFound":
      return "Something this note refers to no longer exists.";
    case "validation":
      return "MyNotes didn't accept this note. Check it, then try again.";
    default:
      return "MyNotes is having trouble right now. Try again in a moment. Your changes are still here.";
  }
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function NoteEditor({ note = null }: { note?: Note | null }) {
  const ids = useId();
  const titleId = `${ids}-title`;
  const titleError = `${ids}-title-error`;
  const contentError = `${ids}-content-error`;

  const editor = useNoteEditor({ note });
  const guard = useUnsavedChangesGuard(editor.isDirty);

  // A new note takes its own address after the first save (US2 review, two rounds):
  // - only once nothing is unsaved: typing may continue during the save, and until it is saved
  //   the page stays here with the Back-button guard in place;
  //   not while the "Discard?" dialog is open, so the user's own navigation choice wins;
  // - with `history.replaceState`, which Next.js keeps in sync without remounting: the
  //   editor, its focus, caret and undo history stay, so nothing typed meanwhile is lost
  //   (NewNoteScreen shows the saved note if Back/Forward later restores this entry);
  // - never after this editor has gone away (the cleanup cancels a pending change).
  const isNew = note === null;
  const { noteId, isDirty } = editor;
  const { release, confirmOpen } = guard;
  useEffect(() => {
    if (!isNew || !noteId || isDirty || confirmOpen) return;
    let cancelled = false;
    void release().then(() => {
      const target = `/app/notes/${noteId}`;
      if (!cancelled && window.location.pathname !== target) {
        window.history.replaceState(null, "", target);
        // The route (and its static <title>) stays "New note"; the tab should not.
        document.title = "Note · MyNotes";
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isNew, noteId, isDirty, confirmOpen, release]);

  const { save, canSave } = editor;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "s") {
        event.preventDefault(); // never the browser's "Save page"
        void save();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [save]);

  const copyMine = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(draftText(editor.draft));
      toast.success("Copied your text to the clipboard.");
    } catch {
      toast.error("Couldn't copy. Select the text and copy it yourself.");
    }
  }, [editor.draft]);

  const { fieldErrors, draft, status } = editor;
  const saving = status === "saving";

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 p-4 sm:p-6">
      <h1 className="sr-only">{editor.noteId ? "Edit note" : "New note"}</h1>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          href={LIST_HREF}
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          All notes
        </Link>
        <div className="flex items-center gap-3">
          <SaveStatus status={status} savedAt={editor.savedAt} />
          <Button
            onClick={() => void save()}
            disabled={!canSave}
            aria-busy={saving}
            aria-keyshortcuts="Control+S Meta+S"
          >
            {saving && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
            Save
          </Button>
        </div>
      </div>

      {status === "error" && editor.error && (
        <div
          role="alert"
          className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-destructive/50 bg-destructive/5 p-3 text-sm"
        >
          <div className="grid gap-1">
            <p className="font-medium">Couldn&apos;t save your note.</p>
            <p>{saveErrorReason(editor.error)}</p>
            {editor.error.requestId && (
              <details className="text-xs text-muted-foreground">
                <summary>Details</summary>
                Request ID: {editor.error.requestId}
              </details>
            )}
          </div>
          <Button size="sm" variant="outline" onClick={() => void save()} disabled={!canSave}>
            Retry
          </Button>
        </div>
      )}

      <div className="grid gap-1.5">
        <Label htmlFor={titleId} className="sr-only">
          Title
        </Label>
        <Input
          id={titleId}
          value={draft.title}
          onChange={(e) => editor.setTitle(e.target.value)}
          placeholder="Title"
          dir="auto"
          maxLength={TITLE_MAX * 2}
          aria-invalid={fieldErrors.title ? true : undefined}
          aria-describedby={fieldErrors.title ? titleError : undefined}
          className="h-11 text-lg font-semibold"
        />
        {fieldErrors.title && (
          <p id={titleError} className="text-sm text-destructive">
            {fieldErrors.title}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-pressed={draft.isPinned}
          onClick={() => editor.setPinned(!draft.isPinned)}
          className={cn(draft.isPinned && "bg-accent")}
        >
          <Pin className={cn("size-4", draft.isPinned && "fill-current")} aria-hidden="true" />
          {draft.isPinned ? "Pinned" : "Pin note"}
        </Button>
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">Color</span>
          <select
            value={draft.color ?? ""}
            onChange={(e) => editor.setColor(isNoteColor(e.target.value) ? e.target.value : null)}
            className="h-8 rounded-md border bg-background px-2 text-sm"
          >
            <option value="">None</option>
            {NOTE_COLORS.map((c) => (
              <option key={c} value={c}>
                {capitalize(c)}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="grid gap-1.5">
        <RichTextEditor
          content={draft.content}
          revision={editor.contentRevision}
          onChange={editor.setContent}
          invalid={Boolean(fieldErrors.content)}
          describedBy={fieldErrors.content ? contentError : undefined}
        />
        {fieldErrors.content && (
          <p id={contentError} className="text-sm text-destructive">
            {fieldErrors.content}
          </p>
        )}
      </div>

      {editor.createdAt && editor.updatedAt && (
        <p className="text-xs text-muted-foreground">
          Created {new Date(editor.createdAt).toLocaleString()} · Last saved{" "}
          {new Date(editor.updatedAt).toLocaleString()}
        </p>
      )}

      <ConflictPanel
        latest={editor.conflict}
        mine={draft}
        onLoadLatest={editor.loadLatest}
        onUseMine={editor.useMine}
        onCopyMine={() => void copyMine()}
      />
      <DeletedElsewhereDialog
        open={editor.deletedElsewhere}
        onCopy={() => void copyMine()}
        onClose={() => guard.leave(LIST_HREF)}
      />
      <DiscardChangesDialog
        open={guard.confirmOpen}
        onStay={guard.stay}
        onDiscard={guard.discard}
      />
    </main>
  );
}
