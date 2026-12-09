"use client";

/**
 * The note's files as chips (T120; ui-states #12–#14):
 * - uploading: name + progress bar, **Cancel**;
 * - failed: reason in an alert, **Retry** (when it can help) and **Remove**;
 * - uploaded: type icon, name, size, "Pending save" until the note is saved, **Download** and
 *   **Remove**.
 */
import { Download, FileText, Image as ImageIcon, RotateCw, X } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { type Attachment, formatBytes } from "@/lib/api/attachments";
import type { UploadItem } from "@/lib/hooks/useAttachmentUploads";

export interface AttachmentListProps {
  attachments: Attachment[];
  /** Ids already saved with the note; the others show "Pending save". */
  savedIds: string[];
  /** Ids the last Save reported as no longer available (expired or removed). */
  unavailableIds?: string[];
  uploads: UploadItem[];
  onRemove: (id: string) => void;
  onDownload: (id: string) => void;
  onRetry: (key: string) => void;
  onCancel: (key: string) => void;
}

const chip = "flex min-w-0 items-center gap-2 rounded-md border px-3 py-2 text-sm";

export function AttachmentList({
  attachments,
  savedIds,
  unavailableIds = [],
  uploads,
  onRemove,
  onDownload,
  onRetry,
  onCancel,
}: AttachmentListProps) {
  if (attachments.length === 0 && uploads.length === 0) return null;
  return (
    <ul aria-label="Attachments" className="grid gap-2 sm:grid-cols-2">
      {attachments.map((a) => {
        const Icon = a.is_image ? ImageIcon : FileText;
        const pending = !savedIds.includes(a.id);
        const unavailable = unavailableIds.includes(a.id);
        return (
          <li
            key={a.id}
            className={unavailable ? `${chip} border-destructive/50 bg-destructive/5` : chip}
          >
            <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate" dir="auto" title={a.original_filename}>
              {a.original_filename}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {formatBytes(a.size_bytes)}
            </span>
            {unavailable ? (
              <span role="alert" className="shrink-0 text-xs text-destructive">
                No longer available
              </span>
            ) : (
              pending && (
                <Badge variant="secondary" className="shrink-0">
                  Pending save
                </Badge>
              )
            )}
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-8 shrink-0"
              aria-label={`Download ${a.original_filename}`}
              onClick={() => onDownload(a.id)}
            >
              <Download className="size-4" aria-hidden="true" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-8 shrink-0"
              aria-label={`Remove ${a.original_filename}`}
              onClick={() => onRemove(a.id)}
            >
              <X className="size-4" aria-hidden="true" />
            </Button>
          </li>
        );
      })}
      {uploads.map((u) =>
        u.status === "uploading" ? (
          <li key={u.key} className={chip}>
            <div className="grid min-w-0 flex-1 gap-1">
              <span className="truncate" dir="auto">
                {u.file.name}
              </span>
              <div
                role="progressbar"
                aria-label={`Uploading ${u.file.name}`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={u.progress}
                className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
              >
                <div
                  className="h-full bg-primary transition-[width]"
                  style={{ width: `${u.progress}%` }}
                />
              </div>
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="shrink-0"
              onClick={() => onCancel(u.key)}
            >
              Cancel
            </Button>
          </li>
        ) : (
          <li key={u.key} className={`${chip} border-destructive/50 bg-destructive/5`}>
            <div className="grid min-w-0 flex-1 gap-0.5">
              <span className="truncate" dir="auto">
                {u.file.name}
              </span>
              <span role="alert" className="text-xs text-destructive">
                {u.error}
              </span>
            </div>
            {u.retryable && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="shrink-0"
                onClick={() => onRetry(u.key)}
              >
                <RotateCw className="size-4" aria-hidden="true" />
                Retry
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="shrink-0"
              aria-label={`Remove ${u.file.name}`}
              onClick={() => onCancel(u.key)}
            >
              <X className="size-4" aria-hidden="true" />
            </Button>
          </li>
        ),
      )}
    </ul>
  );
}
