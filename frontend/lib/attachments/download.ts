"use client";

/**
 * Downloads an attachment: asks the API for a 60 s signed URL (owner only) and opens it.
 * Storage serves it with `Content-Disposition: attachment` and the original name, so the
 * page stays where it is. The URL is used at once and never stored.
 */
import { toast } from "sonner";

import { attachmentsApi } from "@/lib/api/attachments";
import { ApiError } from "@/lib/api/client";

export async function downloadAttachment(id: string): Promise<void> {
  try {
    const { url } = await attachmentsApi.url(id, "attachment");
    const link = document.createElement("a");
    link.href = url;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
  } catch (error) {
    if (error instanceof ApiError && error.kind === "sessionExpired") return; // dialog shown
    toast.error(
      error instanceof ApiError && error.kind === "notFound"
        ? "This file is no longer available."
        : "Couldn't download the file. Try again.",
    );
  }
}
