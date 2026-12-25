"use client";

/**
 * "Attach files" button (T120). Opens the system file picker limited to the allowed types;
 * the chosen files are checked and uploaded by `useAttachmentUploads`.
 */
import { Paperclip } from "lucide-react";
import { useRef } from "react";

import { Button } from "@/components/ui/button";
import { ACCEPT } from "@/lib/api/attachments";

export function AttachmentPicker({
  onFiles,
  disabled,
}: {
  onFiles: (files: File[]) => void;
  disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        <Paperclip className="size-4" aria-hidden="true" />
        Attach files
      </Button>
      <input
        ref={input}
        type="file"
        multiple
        accept={ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-label="Choose files to attach"
        data-testid="attachment-input"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = ""; // choosing the same file again still fires
          if (files.length) onFiles(files);
        }}
      />
    </>
  );
}
