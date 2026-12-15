"use client";

/**
 * Inline file card (T121): name, size and a Download button. The node stores only
 * `attachmentId`; the download URL is requested when the button is pressed (never stored).
 */
import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { Download, FileText } from "lucide-react";

import { Button } from "@/components/ui/button";
import { formatBytes } from "@/lib/api/attachments";
import { downloadAttachment } from "@/lib/attachments/download";
import { useAttachmentDetails } from "@/lib/editor/nodes/attachment-context";
import { cn } from "@/lib/utils";

export function FileAttachmentNodeView({ node, selected }: ReactNodeViewProps) {
  const id = (node.attrs.attachmentId as string | null) ?? "";
  const details = useAttachmentDetails(id);
  const name = details?.original_filename ?? "File";

  return (
    <NodeViewWrapper
      data-type="file-attachment"
      data-attachment-id={id}
      contentEditable={false}
      className={cn(
        "my-2 flex w-fit max-w-full items-center gap-3 rounded-md border bg-muted/40 px-3 py-2 text-sm",
        selected && "ring-2 ring-ring",
      )}
    >
      <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 truncate font-medium" dir="auto">
        {name}
      </span>
      {details && <span className="text-muted-foreground">{formatBytes(details.size_bytes)}</span>}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-label={`Download ${name}`}
        onClick={() => void downloadAttachment(id, details?.original_filename)}
      >
        <Download className="size-4" aria-hidden="true" />
      </Button>
    </NodeViewWrapper>
  );
}
