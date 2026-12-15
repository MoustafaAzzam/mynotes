"use client";

/**
 * Permanent note deletion (T105; ui-states #15; FR-NOTE-07/08). Cancel has the focus when the
 * dialog opens (Radix AlertDialog), so Enter or Escape never deletes by accident. A note that
 * is already gone (404) counts as deleted. Other failures keep the dialog open with a reason.
 */
import { type InfiniteData, useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import type { RefObject } from "react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api/client";
import { noteKeys, type NotePage, notesApi } from "@/lib/api/notes";
import { tagKeys } from "@/lib/api/tags";

function failureReason(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.kind === "network") return "Check your connection, then try again.";
    if (error.kind === "rateLimited") return "Too many requests, try again shortly.";
  }
  return "MyNotes couldn't delete the note right now. Try again in a moment.";
}

/** True only when the server itself says the note doesn't exist. */
async function isGone(noteId: string): Promise<boolean> {
  try {
    await notesApi.get(noteId);
    return false;
  } catch (error) {
    return error instanceof ApiError && error.status === 404 && error.code === "NOT_FOUND";
  }
}

export function DeleteNoteDialog({
  noteId,
  open,
  onOpenChange,
  onDeleted,
  returnFocusTo,
}: {
  noteId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called once the note is gone; the caller leaves the note's page. */
  onDeleted: () => void;
  /** Where keyboard focus goes when the dialog closes (it was opened from a menu item that no
   * longer exists by then). */
  returnFocusTo?: RefObject<HTMLElement | null>;
}) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: async () => {
      try {
        await notesApi.remove(noteId);
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) throw error;
        // Already deleted (in another tab, or on another device) gives the same outcome. But a
        // 404 can also come from a missing route or a wrong address, so it counts only once
        // the note itself is confirmed gone.
        if (await isGone(noteId)) return;
        throw error;
      }
    },
    onSuccess: async () => {
      const detail = noteKeys.detail(noteId);
      // The note screen still watches this entry until the page has left, so the entry is
      // not removed (that would make it fetch the deleted note again). Its copy is marked as
      // old instead: it is never shown again, and a later visit asks the server.
      // Wait for the cancel: a fetch reverted later would restore its fresh timestamp.
      await queryClient.cancelQueries({ queryKey: detail, exact: true });
      queryClient.setQueryData(detail, (old: unknown) => old, { updatedAt: 0 });
      // Take it out of every cached list page at once, so the list never shows it again while
      // its refetch is on the way; then refetch for the true state (paging, counts).
      queryClient.setQueriesData<InfiniteData<NotePage>>({ queryKey: noteKeys.list() }, (data) =>
        data
          ? {
              ...data,
              pages: data.pages.map((page) => ({
                ...page,
                items: page.items.filter((item) => item.id !== noteId),
              })),
            }
          : data,
      );
      void queryClient.invalidateQueries({ queryKey: noteKeys.list() });
      void queryClient.invalidateQueries({ queryKey: tagKeys.all }); // note counts change
      // `onDeleted` (leaving the page) is not called here but per call, below: this handler
      // still runs after the dialog has gone (the user pressed Back meanwhile), and leaving
      // from wherever they are by then would be wrong (US4 review round 5).
    },
  });
  // Once deleted, the page is leaving: nothing in the dialog may run again (a second Delete
  // would delete nothing but repeat the toast and the navigation).
  const pending = remove.isPending || remove.isSuccess;

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return; // the request is on its way (or done); its outcome decides
        if (!next) remove.reset();
        onOpenChange(next);
      }}
    >
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          const target = returnFocusTo?.current;
          if (!target) return;
          event.preventDefault();
          target.focus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Delete permanently?</AlertDialogTitle>
          <AlertDialogDescription>
            This can&apos;t be undone. The note, its tags on this note and its attachments are
            removed for good.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {remove.isError && (
          <p role="alert" className="text-sm text-destructive">
            Couldn&apos;t delete the note. {failureReason(remove.error)}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <Button
            variant="destructive"
            // Per-call callbacks are skipped once the dialog has unmounted.
            onClick={() => remove.mutate(undefined, { onSuccess: () => onDeleted() })}
            disabled={pending}
            aria-busy={pending}
          >
            {pending && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
            Delete
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
