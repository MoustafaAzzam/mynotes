"use client";

/**
 * Downloads an attachment: asks the API for a 60 s signed URL (owner only), fetches the file
 * and saves it under its original name. The page never navigates, so a note with unsaved
 * changes doesn't trigger the browser's "Leave site?" prompt (US5 review), and the CSP needs
 * no frame or navigation exception. Files are at most 10 MB, so holding one in memory is fine.
 * The URL is used at once and never stored.
 */
import { toast } from "sonner";

import { attachmentsApi } from "@/lib/api/attachments";
import { ApiError } from "@/lib/api/client";

export async function downloadAttachment(id: string, filename: string): Promise<void> {
  try {
    const { url } = await attachmentsApi.url(id, "attachment");
    const res = await fetch(url, { credentials: "omit", cache: "no-store" });
    if (!res.ok) throw new Error(`download failed: ${res.status}`);
    const objectUrl = URL.createObjectURL(await res.blob());
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = filename;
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
      error instanceof ApiError && error.kind === "notFound"
        ? "This file is no longer available."
        : "Couldn't download the file. Try again.",
    );
  }
}
