"use client";

/**
 * The workspace list (T078; ui-states #1, #2, #18; FR-NOTE-11): pinned first, then most
 * recently saved. Pin and color are display-only here; they change in the editor (R7).
 * Search, sort, tag filter and paging arrive with US3 (T093).
 */
import { useQuery } from "@tanstack/react-query";
import { NotebookPen, Pin, Plus } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { type NoteSummary, noteKeys, notesApi } from "@/lib/api/notes";
import { cn } from "@/lib/utils";

const COLOR_DOT: Record<string, string> = {
  red: "bg-red-500",
  orange: "bg-orange-500",
  yellow: "bg-yellow-400",
  green: "bg-green-500",
  teal: "bg-teal-500",
  blue: "bg-blue-500",
  purple: "bg-purple-500",
  pink: "bg-pink-500",
};

function NewNoteButton() {
  return (
    <Button asChild>
      <Link href="/app/notes/new">
        <Plus className="size-4" aria-hidden="true" />
        New note
      </Link>
    </Button>
  );
}

function NoteRow({ note }: { note: NoteSummary }) {
  const updated = new Date(note.updated_at);
  return (
    <li>
      <Link
        href={`/app/notes/${note.id}`}
        className="flex flex-col gap-1 rounded-lg border p-3 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex items-center gap-2">
          {note.color && (
            <span
              className={cn("size-2.5 shrink-0 rounded-full", COLOR_DOT[note.color])}
              aria-label={`Color: ${note.color}`}
              role="img"
            />
          )}
          <span className="min-w-0 flex-1 truncate font-medium" dir="auto">
            {note.title}
          </span>
          {note.is_pinned && (
            <Pin
              className="size-4 shrink-0 fill-current text-muted-foreground"
              aria-label="Pinned"
              role="img"
            />
          )}
        </span>
        <span className="line-clamp-2 text-sm text-muted-foreground" dir="auto">
          {note.snippet}
        </span>
        <time dateTime={note.updated_at} className="text-xs text-muted-foreground">
          {updated.toLocaleString()}
        </time>
      </Link>
    </li>
  );
}

export function NoteList() {
  const query = useQuery({
    queryKey: noteKeys.list(),
    queryFn: ({ signal }) => notesApi.list(signal),
  });

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 p-4 sm:p-6">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-xl font-semibold tracking-tight">Notes</h1>
        {query.data && query.data.items.length > 0 && <NewNoteButton />}
      </div>

      {query.isPending && (
        <ul aria-busy="true" aria-label="Loading notes" className="grid gap-2">
          {[0, 1, 2].map((i) => (
            <li key={i}>
              <Skeleton className="h-20 w-full" />
            </li>
          ))}
        </ul>
      )}

      {query.isError && (
        <div role="alert" className="grid justify-items-start gap-2 rounded-md border p-4 text-sm">
          <p className="font-medium">Can&apos;t reach MyNotes</p>
          <p className="text-muted-foreground">Check your connection, then try again.</p>
          <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
            Try again
          </Button>
        </div>
      )}

      {query.data && query.data.items.length === 0 && (
        <section className="flex flex-1 flex-col items-center justify-center gap-3 py-12 text-center">
          <NotebookPen className="size-10 text-muted-foreground" aria-hidden="true" />
          <h2 className="text-lg font-semibold">No notes yet</h2>
          <p className="max-w-sm text-sm text-muted-foreground">
            Write your first note. Nothing is saved until you press Save.
          </p>
          <NewNoteButton />
        </section>
      )}

      {query.data && query.data.items.length > 0 && (
        <ul aria-label="Notes" className="grid gap-2">
          {query.data.items.map((note) => (
            <NoteRow key={note.id} note={note} />
          ))}
        </ul>
      )}
    </main>
  );
}
