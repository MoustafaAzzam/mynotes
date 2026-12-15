"use client";

/**
 * The note editor screen (T075–T077; frontend-spec §6; ui-states #4–#11).
 * Loaded with `next/dynamic` and `ssr: false` (components/editor/note-screens.tsx).
 */
import { ArrowLeft, Loader2, MoreHorizontal, Trash2 } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";

import type { Editor as TiptapEditor } from "@tiptap/core";

import { AttachmentList } from "@/components/attachments/attachment-list";
import { AttachmentPicker } from "@/components/attachments/attachment-picker";
import { ConflictPanel } from "@/components/editor/conflict-panel";
import { DeletedElsewhereDialog } from "@/components/editor/deleted-elsewhere-dialog";
import { NoteMetaBar } from "@/components/editor/note-meta-bar";
import { RichTextEditor } from "@/components/editor/rich-text-editor";
import { SaveStatus } from "@/components/editor/save-status";
import { DiscardChangesDialog } from "@/components/feedback/discard-changes-dialog";
import { DeleteNoteDialog } from "@/components/notes/delete-note-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { type Attachment, ATTACHMENTS_MAX, attachmentsApi } from "@/lib/api/attachments";
import type { ApiError } from "@/lib/api/client";
import type { Note } from "@/lib/api/notes";
import { tagKeys, tagsApi } from "@/lib/api/tags";
import {
  isMissingAttachment,
  isMissingTag,
  missingAttachmentIds,
  useNoteEditor,
} from "@/lib/hooks/useNoteEditor";
import { downloadAttachment } from "@/lib/attachments/download";
import { insertAttachmentNode, removeAttachmentNodes } from "@/lib/editor/attachment-nodes";
import { AttachmentDetailsContext } from "@/lib/editor/nodes/attachment-context";
import { useAttachmentUploads } from "@/lib/hooks/useAttachmentUploads";
import { useUnsavedChangesGuard } from "@/lib/hooks/useUnsavedChangesGuard";
import { draftText, TITLE_MAX } from "@/lib/notes/draft";

export const LIST_HREF = "/app";

function saveErrorReason(error: ApiError): string {
  switch (error.kind) {
    case "network":
      return "Check your connection, then try again. Your changes are still here.";
    case "rateLimited":
      return "Too many requests, try again shortly.";
    case "notFound":
      if (isMissingTag(error)) {
        return "A tag on this note was deleted. Remove it from the note, then save again.";
      }
      if (isMissingAttachment(error)) {
        return "A file on this note is no longer available. Remove it, then save again.";
      }
      return "Something this note refers to no longer exists.";
    case "validation":
      return "MyNotes didn't accept this note. Check it, then try again.";
    default:
      return "MyNotes is having trouble right now. Try again in a moment. Your changes are still here.";
  }
}

export function NoteEditor({ note = null }: { note?: Note | null }) {
  const ids = useId();
  const titleId = `${ids}-title`;
  const titleError = `${ids}-title-error`;
  const contentError = `${ids}-content-error`;

  const editor = useNoteEditor({ note });
  // Attachments (US5). A finished upload joins the draft and appears in the body; Remove takes
  // it out of both. A file that was never saved is discarded on the server at once (else the
  // expiry job removes it); a saved one is deleted by the next Save.
  const tiptap = useRef<TiptapEditor | null>(null);
  const savingRef = useRef(false);
  savingRef.current = editor.status === "saving";
  const onEditor = useCallback((instance: TiptapEditor | null) => {
    tiptap.current = instance;
  }, []);
  const { addAttachment, removeAttachment, savedAttachmentIds } = editor;
  // Ids the body may show: the draft's files. Image/file nodes for any other id (pasted from
  // another note, or undone back after Remove) are dropped by the editor (US5 review).
  const knownIds = useRef(new Set<string>());
  knownIds.current = new Set(editor.draft.attachmentIds);
  const isKnownAttachment = useCallback((id: string) => knownIds.current.has(id), []);
  const onUploaded = useCallback(
    (attachment: Attachment) => {
      addAttachment(attachment);
      knownIds.current.add(attachment.id); // before the node goes in (the render comes later)
      if (tiptap.current && !tiptap.current.isDestroyed) {
        insertAttachmentNode(tiptap.current, attachment);
      }
    },
    [addAttachment],
  );
  const uploads = useAttachmentUploads({
    attachedCount: editor.draft.attachmentIds.length,
    onUploaded,
  });
  const onRemoveAttachment = useCallback(
    (id: string) => {
      if (tiptap.current && !tiptap.current.isDestroyed) removeAttachmentNodes(tiptap.current, id);
      removeAttachment(id);
      // Not while saving: that Save still sends this id, and a discard winning the race would
      // fail it (US5 review). It is discarded once the Save is over, if still unwanted.
      if (savedAttachmentIds.includes(id)) return;
      if (savingRef.current) removedWhileSaving.current.add(id);
      else attachmentsApi.discard(id).catch(() => undefined); // else it expires within 24 h
    },
    [removeAttachment, savedAttachmentIds],
  );
  const removedWhileSaving = useRef(new Set<string>());
  const saveOver = editor.status !== "saving";
  const draftIds = editor.draft.attachmentIds;
  useEffect(() => {
    if (!saveOver || removedWhileSaving.current.size === 0) return;
    for (const id of removedWhileSaving.current) {
      // The Save may have attached it (then the next Save deletes it), or it was added again.
      if (!savedAttachmentIds.includes(id) && !draftIds.includes(id)) {
        attachmentsApi.discard(id).catch(() => undefined);
      }
    }
    removedWhileSaving.current.clear();
  }, [saveOver, savedAttachmentIds, draftIds]);
  const draftAttachments = editor.draft.attachmentIds
    .map((id) => editor.attachments[id])
    .filter((a): a is Attachment => a !== undefined);

  // Uploads under way count as unsaved work: leaving would cancel them (US5 review).
  const guard = useUnsavedChangesGuard(editor.isDirty || uploads.uploading);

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
  const uploading = uploads.uploading;
  useEffect(() => {
    // Not while a file is still uploading either: the guard (and its Back sentinel) must stay
    // until that file is in a saved note (US5 review round 2).
    if (!isNew || !noteId || isDirty || uploading || confirmOpen) return;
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
  }, [isNew, noteId, isDirty, uploading, confirmOpen, release]);

  const { save, canSave } = editor;
  const tagList = useQuery({
    queryKey: tagKeys.all,
    queryFn: ({ signal }) => tagsApi.list(signal),
  });
  const tagNames = {
    ...editor.tagNames,
    ...Object.fromEntries((tagList.data ?? []).map((t) => [t.id, t.name])),
  };
  // While the delete dialog is open (or its request is finishing) nothing may be saved: a save
  // racing the delete would either land on a deleted note or write to one being deleted.
  const [deleteOpen, setDeleteOpen] = useState(false);
  const deletingRef = useRef(false);
  deletingRef.current = deleteOpen;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "s") {
        event.preventDefault(); // never the browser's "Save page"
        if (!deletingRef.current) void save();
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
  const moreActionsRef = useRef<HTMLButtonElement>(null);
  const { leave } = guard;
  const onDeleted = useCallback(() => {
    toast.success("Note deleted.");
    // Unsaved edits go with the note without a "Discard?" question (the dialog already said
    // the deletion is permanent). Replace, so Back doesn't return to the deleted note.
    leave(LIST_HREF, { replace: true });
  }, [leave]);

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
          {editor.noteId && (
            // Not modal: the delete dialog opens from this menu, and a modal menu closing under
            // a modal dialog can leave the page unclickable (a known Radix interaction).
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button ref={moreActionsRef} variant="ghost" size="icon" aria-label="More actions">
                  <MoreHorizontal className="size-4" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  disabled={saving}
                  className="text-destructive focus:text-destructive"
                  onSelect={() => setDeleteOpen(true)}
                >
                  <Trash2 aria-hidden="true" />
                  Delete note
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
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

      <NoteMetaBar
        isPinned={draft.isPinned}
        color={draft.color}
        tagIds={draft.tagIds}
        tagNames={tagNames}
        onPinnedChange={editor.setPinned}
        onColorChange={editor.setColor}
        onTagsChange={editor.setTagIds}
      />

      <AttachmentDetailsContext.Provider value={editor.attachments}>
        <div className="grid gap-1.5">
          <RichTextEditor
            onEditor={onEditor}
            isKnownAttachment={isKnownAttachment}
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
      </AttachmentDetailsContext.Provider>

      <section aria-label="Files" className="grid gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <AttachmentPicker
            onFiles={uploads.add}
            disabled={draft.attachmentIds.length >= ATTACHMENTS_MAX}
          />
          <span className="text-xs text-muted-foreground">
            Images, PDF, text, CSV and Office files up to 10 MB.
          </span>
        </div>
        <AttachmentList
          attachments={draftAttachments}
          savedIds={savedAttachmentIds}
          unavailableIds={missingAttachmentIds(editor.error)}
          uploads={uploads.items}
          onRemove={onRemoveAttachment}
          onDownload={(id) =>
            void downloadAttachment(id, editor.attachments[id]?.original_filename)
          }
          onRetry={uploads.retry}
          onCancel={uploads.remove}
        />
      </section>

      {editor.createdAt && editor.updatedAt && (
        <p className="text-xs text-muted-foreground">
          Created {new Date(editor.createdAt).toLocaleString()} · Last saved{" "}
          {new Date(editor.updatedAt).toLocaleString()}
        </p>
      )}

      <ConflictPanel
        latest={editor.conflict}
        tagNames={tagNames}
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
      {editor.noteId && (
        <DeleteNoteDialog
          noteId={editor.noteId}
          open={deleteOpen}
          onOpenChange={setDeleteOpen}
          onDeleted={onDeleted}
          returnFocusTo={moreActionsRef}
        />
      )}
      <DiscardChangesDialog
        open={guard.confirmOpen}
        onStay={guard.stay}
        onDiscard={guard.discard}
      />
    </main>
  );
}
