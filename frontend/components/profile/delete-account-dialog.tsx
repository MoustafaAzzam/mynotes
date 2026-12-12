"use client";

/**
 * Account deletion (T131; FR-PROFILE-06; ui-states #16; research R11). The user types DELETE
 * to enable the button; Cancel has the focus when the dialog opens, so Enter or Escape never
 * deletes. On 202 the user is signed out and sent to the login page, which confirms the
 * deletion. A request that already
 * exists (401 ACCOUNT_DELETED) gives the same outcome. Cancelling changes nothing.
 */
import { useMutation } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { ACCOUNT_DELETED_LOGIN } from "@/components/auth/account-deleted-gate";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api/client";
import { DELETE_PHRASE, profileApi } from "@/lib/api/profile";
import { useSession } from "@/lib/session-context";

function failureReason(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.kind === "network") return "Check your connection, then try again.";
    if (error.kind === "rateLimited") return "Too many requests, try again later.";
  }
  return "MyNotes couldn't delete the account right now. Try again in a moment.";
}

export function DeleteAccountDialog() {
  const router = useRouter();
  const { signOut } = useSession();
  const inputId = useId();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");

  const remove = useMutation({
    mutationFn: async () => {
      try {
        await profileApi.requestDeletion();
      } catch (error) {
        // Already requested (another tab or device): the outcome is the same.
        if (!(error instanceof ApiError && error.kind === "accountDeleted")) throw error;
      }
    },
    onSuccess: async () => {
      try {
        await signOut();
      } finally {
        router.replace(ACCOUNT_DELETED_LOGIN);
        router.refresh();
      }
    },
  });
  const pending = remove.isPending || remove.isSuccess;

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        if (!next) {
          setTyped("");
          remove.reset();
        }
        setOpen(next);
      }}
    >
      <AlertDialogTrigger asChild>
        <Button variant="destructive" className="h-11 md:h-9">
          Delete account
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete your account?</AlertDialogTitle>
          <AlertDialogDescription>
            This can&apos;t be undone. You&apos;ll be signed out at once, and your notes, tags,
            attachments, avatar and the account itself are permanently removed within 24 hours.
            Copies in our provider&apos;s backups expire on their own retention schedule.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor={inputId}>Type {DELETE_PHRASE} to confirm</Label>
          <Input
            id={inputId}
            value={typed}
            autoComplete="off"
            spellCheck={false}
            className="h-11 md:h-9"
            disabled={pending}
            onChange={(event) => setTyped(event.target.value)}
          />
        </div>
        {remove.isError && (
          <p role="alert" className="text-sm text-destructive">
            Couldn&apos;t delete the account. {failureReason(remove.error)}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <Button
            variant="destructive"
            disabled={typed !== DELETE_PHRASE || pending}
            onClick={() => remove.mutate()}
          >
            {pending && <Loader2 className="animate-spin" aria-hidden="true" />}
            Delete account
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
