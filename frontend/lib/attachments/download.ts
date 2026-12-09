"use client";

/**
 * Downloads an attachment: asks the API for a 60 s signed URL (owner only), fetches the file
 * and saves it under its original name. The page never navigates, so a note with unsaved
 * changes doesn't trigger the browser's "Leave site?" prompt (US5 review), and the CSP needs
 * no frame or navigation exception. Files are at most 10 MB, so holding one in memory is fine.
 * The URL is used at once and never stored.
 */
import { toast } from "sonner";

import { attachmentsApi, extensionFor } from "@/lib/api/attachments";
import { ApiError } from "@/lib/api/client";

class FileGone extends Error {}

/** `filename`: the original name; when unknown, `file.<ext>` from the stored type. */
export async function downloadAttachment(id: string, filename?: string): Promise<void> {
  try {
    const { url } = await attachmentsApi.url(id, "attachment");
    const res = await fetch(url, { credentials: "omit", cache: "no-store" });
    // Storage answers 400 or 404 for an object that is gone: retrying won't help.
    if (res.status === 400 || res.status === 404) throw new FileGone();
    if (!res.ok) throw new Error(`download failed: ${res.status}`);
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = filename || `file.${extensionFor(blob.type)}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Give the browser time to start the download before the copy is released.
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  } catch (error) {
    if (
      error instanceof ApiError &&
      (error.kind === "sessionExpired" || error.kind === "accountDeleted")
    ) {
      return; // the app-wide dialog explains it
    }
    toast.error(
      error instanceof FileGone || (error instanceof ApiError && error.kind === "notFound")
        ? "This file is no longer available."
        : "Couldn't download the file. Try again.",
    );
  }
}
