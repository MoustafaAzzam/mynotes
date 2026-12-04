"use client";

/** The note was deleted on another device (T076; ui-states #10). The draft stays copyable. */
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

export function DeletedElsewhereDialog({
  open,
  onCopy,
  onClose,
}: {
  open: boolean;
  onCopy: () => void;
  onClose: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={() => undefined}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>This note no longer exists.</AlertDialogTitle>
          <AlertDialogDescription>
            It was deleted on another device, so your changes can&apos;t be saved to it. Copy your
            text first if you want to keep it.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="outline" onClick={onCopy}>
            Copy my text
          </Button>
          <Button onClick={onClose}>Close</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
