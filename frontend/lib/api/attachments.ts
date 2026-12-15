"use client";

/**
 * Attachment API calls (US5; contracts `uploadAttachment`, `discardPendingAttachment`,
 * `getAttachmentDownloadUrl`) and the client-side pre-checks (frontend-spec §11: for
 * usability only; the API and the bucket enforce the real rules, research R9).
 * Components use `attachmentsApi`; tests mock this module.
 */
import { getApiClient } from "@/lib/api";
import type { components } from "@/lib/api/schema";

export type Attachment = components["schemas"]["Attachment"];
export type Disposition = "inline" | "attachment";

export interface SignedUrl {
  url: string;
  expires_at: string;
}

/** Same as the API default (ATTACH_MAX_BYTES). */
export const ATTACH_MAX_BYTES = 10 * 1024 * 1024;
/** Same as the API (ATTACHMENTS_MAX). */
export const ATTACHMENTS_MAX = 20;

/** Extensions the API accepts (backend filetypes.EXTENSION_TYPES). No SVG. */
export const ALLOWED_EXTENSIONS = [
  "jpg",
  "jpeg",
  "png",
  "gif",
  "webp",
  "pdf",
  "txt",
  "md",
  "markdown",
  "csv",
  "docx",
  "xlsx",
  "pptx",
] as const;

/** The file picker's `accept` attribute. */
export const ACCEPT = ALLOWED_EXTENSIONS.map((ext) => `.${ext}`).join(",");

export const PRECHECK_MESSAGES = {
  tooLarge: "Larger than 10 MB",
  type: "File type not allowed",
  empty: "The file is empty",
} as const;

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** A reason the file can't be uploaded, or null when it may be sent. */
export function precheck(file: File): string | null {
  if (!(ALLOWED_EXTENSIONS as readonly string[]).includes(extensionOf(file.name))) {
    return PRECHECK_MESSAGES.type;
  }
  if (file.size > ATTACH_MAX_BYTES) return PRECHECK_MESSAGES.tooLarge;
  if (file.size === 0) return PRECHECK_MESSAGES.empty;
  return null;
}

/** A file extension for a stored type, for when the original name is not known. */
export function extensionFor(contentType: string): string {
  const known: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/gif": "gif",
    "image/webp": "webp",
    "application/pdf": "pdf",
    "text/plain": "txt",
    "text/markdown": "md",
    "text/csv": "csv",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  };
  return known[contentType.split(";")[0]!.trim().toLowerCase()] ?? "bin";
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const attachmentKeys = {
  all: ["attachments"] as const,
  url: (id: string, disposition: Disposition) => ["attachments", id, "url", disposition] as const,
};

export const attachmentsApi = {
  async upload(
    file: File,
    options: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
  ): Promise<Attachment> {
    const body = new FormData();
    body.append("file", file, file.name);
    const res = await getApiClient().post<Attachment>("/api/v1/attachments", {
      body,
      signal: options.signal,
      onUploadProgress: options.onProgress ?? (() => undefined),
    });
    return res.data;
  },

  /** Discard a staged upload (never saved with a note). */
  async discard(id: string): Promise<void> {
    await getApiClient().delete(`/api/v1/attachments/${encodeURIComponent(id)}`);
  },

  /** A 60 s signed URL, issued only to the owner. */
  async url(id: string, disposition: Disposition, signal?: AbortSignal): Promise<SignedUrl> {
    const res = await getApiClient().get<SignedUrl>(
      `/api/v1/attachments/${encodeURIComponent(id)}/download`,
      { query: { disposition }, signal },
    );
    return res.data;
  },
};

export type AttachmentsApi = typeof attachmentsApi;
