"use client";

/**
 * Gives the editor's node views the details of each attachment (name, size, type) by id.
 * The document itself stores only `attachmentId` (research R6); names and signed URLs are
 * looked up, never stored.
 */
import { createContext, useContext } from "react";

import type { Attachment } from "@/lib/api/attachments";

export const AttachmentDetailsContext = createContext<Record<string, Attachment>>({});

export function useAttachmentDetails(id: string | null): Attachment | undefined {
  const all = useContext(AttachmentDetailsContext);
  return id ? all[id] : undefined;
}
