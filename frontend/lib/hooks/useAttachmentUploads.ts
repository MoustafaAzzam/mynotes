"use client";

/**
 * Uploads in progress and failed uploads for one note editor (T120; ui-states #12–#14;
 * FR-ATTACH-06). A finished upload leaves this list: it is handed to `onUploaded` and from then
 * on lives in the draft (`attachmentIds`), so a failed note Save is retried with the same
 * staged ids and nothing is uploaded twice (research R21).
 */
import { useCallback, useEffect, useRef, useState } from "react";

import {
  type Attachment,
  ATTACHMENTS_MAX,
  attachmentsApi,
  PRECHECK_MESSAGES,
  precheck,
} from "@/lib/api/attachments";
import { ApiError } from "@/lib/api/client";

export interface UploadItem {
  key: string;
  file: File;
  status: "uploading" | "failed";
  /** 0–100 while uploading. */
  progress: number;
  error: string | null;
  /** Retry makes sense (network, rate limit, server trouble), not for a refused file. */
  retryable: boolean;
}

export const UPLOAD_MESSAGES = {
  ...PRECHECK_MESSAGES,
  limit: `A note can have at most ${ATTACHMENTS_MAX} files`,
  network: "Upload failed. Check your connection.",
  rateLimited: "Too many uploads. Try again shortly.",
  session: "Your session expired. Sign in, then retry.",
  service: "Upload failed. Try again.",
} as const;

function failure(error: unknown): { message: string; retryable: boolean } {
  if (!(error instanceof ApiError)) return { message: UPLOAD_MESSAGES.service, retryable: true };
  if (error.status === 413) return { message: UPLOAD_MESSAGES.tooLarge, retryable: false };
  if (error.status === 415) return { message: UPLOAD_MESSAGES.type, retryable: false };
  if (error.kind === "validation") return { message: error.message, retryable: false };
  if (error.kind === "network") return { message: UPLOAD_MESSAGES.network, retryable: true };
  if (error.kind === "rateLimited")
    return { message: UPLOAD_MESSAGES.rateLimited, retryable: true };
  if (error.kind === "sessionExpired") return { message: UPLOAD_MESSAGES.session, retryable: true };
  return { message: UPLOAD_MESSAGES.service, retryable: true };
}

let nextKey = 0;

export function useAttachmentUploads({
  attachedCount,
  onUploaded,
}: {
  /** Attachments already in the draft (they count toward the per-note limit). */
  attachedCount: number;
  onUploaded: (attachment: Attachment) => void;
}) {
  const [items, setItems] = useState<UploadItem[]>([]);
  const controllers = useRef(new Map<string, AbortController>());
  const onUploadedRef = useRef(onUploaded);
  onUploadedRef.current = onUploaded;
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    const live = controllers.current;
    return () => {
      // Leaving the editor cancels what is still uploading (the draft is gone anyway).
      mounted.current = false;
      for (const controller of live.values()) controller.abort();
      live.clear();
    };
  }, []);

  const update = useCallback((key: string, patch: Partial<UploadItem>) => {
    if (!mounted.current) return;
    setItems((list) => list.map((item) => (item.key === key ? { ...item, ...patch } : item)));
  }, []);

  const drop = useCallback((key: string) => {
    controllers.current.get(key)?.abort();
    controllers.current.delete(key);
    if (mounted.current) setItems((list) => list.filter((item) => item.key !== key));
  }, []);

  const send = useCallback(
    async (key: string, file: File) => {
      const controller = new AbortController();
      controllers.current.set(key, controller);
      update(key, { status: "uploading", progress: 0, error: null });
      try {
        const attachment = await attachmentsApi.upload(file, {
          signal: controller.signal,
          onProgress: (fraction) => update(key, { progress: Math.round(fraction * 100) }),
        });
        controllers.current.delete(key);
        if (!mounted.current) return;
        setItems((list) => list.filter((item) => item.key !== key));
        onUploadedRef.current(attachment);
      } catch (error) {
        controllers.current.delete(key);
        if (error instanceof ApiError && error.kind === "aborted") return; // Cancel: already gone
        const { message, retryable } = failure(error);
        update(key, { status: "failed", error: message, retryable });
      }
    },
    [update],
  );

  const itemsRef = useRef(items);
  itemsRef.current = items;

  const add = useCallback(
    (files: File[]) => {
      const uploading = itemsRef.current.filter((i) => i.status === "uploading").length;
      let room = ATTACHMENTS_MAX - attachedCount - uploading;
      const added: UploadItem[] = [];
      const toSend: UploadItem[] = [];
      for (const file of files) {
        const key = `upload-${++nextKey}`;
        const refused = precheck(file) ?? (room <= 0 ? UPLOAD_MESSAGES.limit : null);
        if (refused) {
          added.push({
            key,
            file,
            status: "failed",
            progress: 0,
            error: refused,
            retryable: false,
          });
          continue;
        }
        room -= 1;
        const item: UploadItem = {
          key,
          file,
          status: "uploading",
          progress: 0,
          error: null,
          retryable: false,
        };
        added.push(item);
        toSend.push(item);
      }
      setItems((list) => [...list, ...added]);
      for (const item of toSend) void send(item.key, item.file);
    },
    [attachedCount, send],
  );

  const retry = useCallback(
    (key: string) => {
      const item = itemsRef.current.find((i) => i.key === key);
      if (item && item.status === "failed" && item.retryable) void send(key, item.file);
    },
    [send],
  );

  return {
    items,
    add,
    retry,
    /** Cancel an upload in progress, or dismiss a failed one. */
    remove: drop,
    uploading: items.some((i) => i.status === "uploading"),
  };
}
