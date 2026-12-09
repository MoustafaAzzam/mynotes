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

/** Storage's own "no such object" answer (code `NoSuchKey`, or older versions'
 * `error: not_found`), as the API's cleanup job judges it. A bare 400/404 is not trusted: an
 * expired token or a proxy gives those too, and "Try again" is then the right advice. */
async function isMissingObject(res: Response): Promise<boolean> {
  if (res.status !== 400 && res.status !== 404) return false;
  const body = (await res.json().catch(() => null)) as { code?: unknown; error?: unknown } | null;
  if (!body || typeof body !== "object") return false;
  return body.code === "NoSuchKey" || (body.code === undefined && body.error === "not_found");
}

/** `filename`: the original name; when unknown, `file.<ext>` from the stored type. */
export async function downloadAttachment(id: string, filename?: string): Promise<void> {
  try {
    const { url } = await attachmentsApi.url(id, "attachment");
    const res = await fetch(url, { credentials: "omit", cache: "no-store" });
    if (await isMissingObject(res)) throw new FileGone(); // retrying won't help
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
