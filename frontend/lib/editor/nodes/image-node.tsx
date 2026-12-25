"use client";

/**
 * Inline image (T121). The node stores only `attachmentId` (+ `alt`); the picture is shown
 * through a 60 s signed URL fetched from `/attachments/{id}/download?disposition=inline`:
 * - only once the image scrolls near the viewport (lazy),
 * - cached for 45 s, so a fresh URL is fetched before the old one expires,
 * - fetched again when the browser fails to load an expired URL.
 */
import { useQuery } from "@tanstack/react-query";
import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { ImageOff, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { attachmentKeys, attachmentsApi } from "@/lib/api/attachments";
import { useAttachmentDetails } from "@/lib/editor/nodes/attachment-context";
import { cn } from "@/lib/utils";

export const URL_FRESH_MS = 45_000;

/** True once the element has come near the viewport (always true without IntersectionObserver). */
function useNearViewport(ref: React.RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (near || !ref.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setNear(true);
      },
      { rootMargin: "200px" },
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [near, ref]);
  return near;
}

export function ImageNodeView({ node, selected }: ReactNodeViewProps) {
  const id = (node.attrs.attachmentId as string | null) ?? "";
  const alt = (node.attrs.alt as string | null) ?? "";
  const details = useAttachmentDetails(id);
  const ref = useRef<HTMLElement>(null);
  const near = useNearViewport(ref);
  const [broken, setBroken] = useState(false);

  const signed = useQuery({
    queryKey: attachmentKeys.url(id, "inline"),
    queryFn: ({ signal }) => attachmentsApi.url(id, "inline", signal),
    enabled: near && id !== "",
    staleTime: URL_FRESH_MS,
    gcTime: URL_FRESH_MS,
    retry: false,
  });

  const label = alt || details?.original_filename || "Image";

  const onError = () => {
    // An expired URL: fetch a new one once; a second failure is shown as unavailable.
    if (Date.now() - signed.dataUpdatedAt > 5_000) void signed.refetch();
    else setBroken(true);
  };

  return (
    <NodeViewWrapper
      as="figure"
      ref={ref}
      data-type="image"
      data-attachment-id={id}
      contentEditable={false}
      className={cn("my-2 w-fit max-w-full", selected && "rounded-md ring-2 ring-ring")}
    >
      {signed.isError || broken ? (
        <div className="flex items-center gap-2 rounded-md border border-dashed p-3 text-sm text-muted-foreground">
          <ImageOff className="size-4" aria-hidden="true" />
          <span dir="auto">{label}</span>
          <span>· Image not available</span>
        </div>
      ) : signed.data ? (
        // eslint-disable-next-line @next/next/no-img-element -- signed, short-lived Storage URL
        <img
          src={signed.data.url}
          alt={label}
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={onError}
          className="max-h-96 max-w-full rounded-md border object-contain"
        />
      ) : (
        <div
          role="status"
          className="flex h-24 w-48 items-center justify-center gap-2 rounded-md border border-dashed text-sm text-muted-foreground"
        >
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          <span>Loading image</span>
        </div>
      )}
    </NodeViewWrapper>
  );
}
