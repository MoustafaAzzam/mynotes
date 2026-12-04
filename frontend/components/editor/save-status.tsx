"use client";

/** The editor's save badge (T075; ui-states #4–#9), announced politely. */
import { useEffect, useState } from "react";

import type { EditorStatus } from "@/lib/hooks/useNoteEditor";
import { cn } from "@/lib/utils";

const RELATIVE = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

export function relativeTime(from: number, now: number): string {
  const seconds = Math.round((from - now) / 1000);
  if (Math.abs(seconds) < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (Math.abs(minutes) < 60) return RELATIVE.format(minutes, "minute");
  return RELATIVE.format(Math.round(minutes / 60), "hour");
}

export function SaveStatus({ status, savedAt }: { status: EditorStatus; savedAt: number | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (status !== "saved") return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [status, savedAt]);

  const label: Record<EditorStatus, string> = {
    clean: "",
    dirty: "Unsaved changes",
    saving: "Saving…",
    saved: savedAt !== null ? `Saved · ${relativeTime(savedAt, now)}` : "Saved",
    error: "Couldn't save",
    conflict: "Changed elsewhere",
  };

  return (
    <span
      role="status"
      aria-live="polite"
      data-status={status}
      className={cn(
        "inline-flex min-h-6 items-center gap-1.5 text-xs",
        status === "dirty" && "text-foreground",
        status === "saved" && "text-muted-foreground",
        status === "saving" && "text-muted-foreground",
        (status === "error" || status === "conflict") && "font-medium text-destructive",
      )}
    >
      {status === "dirty" && (
        <span className="size-2 rounded-full bg-amber-500" aria-hidden="true" />
      )}
      {label[status]}
    </span>
  );
}
