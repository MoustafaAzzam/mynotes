"use client";

/**
 * Route-level screens for `/app/notes/new` and `/app/notes/[noteId]` (T077). The editor is
 * loaded with `next/dynamic` and `ssr: false`: it never renders on the server (T056).
 */
import { useQuery } from "@tanstack/react-query";
import { FileQuestion } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api/client";
import { noteKeys, notesApi } from "@/lib/api/notes";

function EditorSkeleton() {
  return (
    <main
      aria-busy="true"
      aria-label="Loading note"
      className="mx-auto grid w-full max-w-3xl gap-4 p-4 sm:p-6"
    >
      <Skeleton className="h-9 w-40" />
      <Skeleton className="h-11 w-full" />
      <Skeleton className="h-[40vh] w-full" />
    </main>
  );
}

const NoteEditor = dynamic(
  () => import("@/components/editor/note-editor").then((m) => m.NoteEditor),
  { ssr: false, loading: EditorSkeleton },
);

export function NewNoteScreen() {
  return <NoteEditor />;
}

/** Cached data younger than this (a save just put it there) is used without waiting. */
const FRESH_MS = 5_000;

export function ExistingNoteScreen({ noteId }: { noteId: string }) {
  const [mountedAt] = useState(() => Date.now());
  const query = useQuery({
    queryKey: noteKeys.detail(noteId),
    queryFn: ({ signal }) => notesApi.get(noteId, signal),
    // Always fetch the latest when the note is opened: a cached copy may be older than an
    // edit made on another device (US2 review). Later refetches never reach a mounted editor,
    // which takes the note only when it mounts.
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
  });
  const fresh = query.data !== undefined && query.dataUpdatedAt >= mountedAt - FRESH_MS;

  if (!fresh && !query.isError) return <EditorSkeleton />;

  if (query.isError) {
    const error = query.error;
    const missing =
      error instanceof ApiError && (error.kind === "notFound" || error.kind === "validation");
    return (
      <main className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <FileQuestion className="size-10 text-muted-foreground" aria-hidden="true" />
        {missing ? (
          <>
            <h1 className="text-xl font-semibold">Note not found</h1>
            <p className="max-w-sm text-sm text-muted-foreground">
              It may have been deleted, or the link is wrong.
            </p>
          </>
        ) : (
          <div role="alert" className="grid gap-1">
            <h1 className="text-xl font-semibold">Can&apos;t reach MyNotes</h1>
            <p className="max-w-sm text-sm text-muted-foreground">
              Check your connection, then try again.
            </p>
          </div>
        )}
        <div className="flex gap-2">
          {!missing && <Button onClick={() => void query.refetch()}>Try again</Button>}
          <Button variant="outline" asChild>
            <Link href="/app">All notes</Link>
          </Button>
        </div>
      </main>
    );
  }

  if (!fresh || query.data === undefined) return <EditorSkeleton />;
  return <NoteEditor key={noteId} note={query.data} />;
}
