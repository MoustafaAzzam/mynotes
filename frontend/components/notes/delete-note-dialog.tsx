"use client";

/**
 * Permanent note deletion (T105; ui-states #15; FR-NOTE-07/08). Cancel has the focus when the
 * dialog opens (Radix AlertDialog), so Enter or Escape never deletes by accident. A note that
 * is already gone (404) counts as deleted. Other failures keep the dialog open with a reason.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";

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
import { noteKeys, notesApi } from "@/lib/api/notes";
import { tagKeys } from "@/lib/api/tags";

function failureReason(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.kind === "network") return "Check your connection, then try again.";
    if (error.kind === "rateLimited") return "Too many requests, try again shortly.";
  }
  return "MyNotes couldn't delete the note right now. Try again in a moment.";
}

export function DeleteNoteDialog({
  noteId,
  open,
  onOpenChange,
  onDeleted,
}: {
  noteId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called once the note is gone; the caller leaves the note's page. */
  onDeleted: () => void;
}) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: async () => {
      try {
        await notesApi.remove(noteId);
      } catch (error) {
        // Already deleted (here in another tab, or on another device): the outcome is the same.
        if (error instanceof ApiError && error.kind === "notFound") return;
        throw error;
      }
    },
    onSuccess: () => {
      // The open editor took its copy when it mounted, so dropping the cache can't disturb it;
      // a later visit to this note's address fetches again and finds it gone.
      queryClient.removeQueries({ queryKey: noteKeys.detail(noteId), exact: true });
      void queryClient.invalidateQueries({ queryKey: noteKeys.list() });
      void queryClient.invalidateQueries({ queryKey: tagKeys.all }); // note counts change
      onDeleted();
    },
  });
  const pending = remove.isPending;

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return; // the request is on its way; its outcome decides
        if (!next) remove.reset();
        onOpenChange(next);
      }}
    >
      <AlertDialogContent>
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
            onClick={() => remove.mutate()}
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
