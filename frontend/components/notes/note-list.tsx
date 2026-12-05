"use client";

/**
 * The workspace list (T078, T093; ui-states #1, #2, #3, #18; FR-PIN-01, FR-LIST-01,
 * FR-NOTE-11). Pinned notes come first, then the chosen sort; pages load as the end of the list
 * scrolls into view (or with "Load more"). Pin, color and tags are display-only here: they
 * change in the editor and are saved with it (research R7).
 */
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { NotebookPen, Pin, Plus, SearchX } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import {
  type ListChange,
  ListControls,
  liveListView,
  rememberListAddress,
  SEARCH_DEBOUNCE_MS,
  urlQ,
  writeListUrl,
} from "@/components/notes/list-controls";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api/client";
import { type NoteSummary, noteKeys, notesApi } from "@/lib/api/notes";
import { tagKeys, tagsApi } from "@/lib/api/tags";
import { listHref, listParamsOf, readListView } from "@/lib/notes/list-params";
import { trimPy } from "@/lib/text";
import { cn } from "@/lib/utils";

export const COLOR_DOT: Record<string, string> = {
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
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <time dateTime={note.updated_at}>{new Date(note.updated_at).toLocaleString()}</time>
          {note.tags.length > 0 && (
            <span className="flex flex-wrap gap-1" aria-label="Tags">
              {note.tags.map((t) => (
                <span key={t.id} className="rounded-full bg-muted px-2 py-0.5" dir="auto">
                  {t.name}
                </span>
              ))}
            </span>
          )}
        </span>
      </Link>
    </li>
  );
}

function Group({ label, notes }: { label: string; notes: NoteSummary[] }) {
  if (notes.length === 0) return null;
  return (
    <section className="grid gap-2" aria-label={label}>
      <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</h2>
      <ul aria-label={label === "Pinned" ? "Pinned notes" : "Notes"} className="grid gap-2">
        {notes.map((note) => (
          <NoteRow key={note.id} note={note} />
        ))}
      </ul>
    </section>
  );
}

export function NoteList() {
  const search = useSearchParams();
  const searchKey = search.toString();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `searchKey` is the content of `search`
  const view = useMemo(() => readListView(search), [searchKey]);
  // The search box's text lives here. Typing changes only the request (after 300 ms of quiet,
  // FR-SEARCH-01), never the address while typing. The address takes the text when the user
  // commits it (Enter, leaving the box, or changing the sort or filter), in that event, so no
  // write can land during a later navigation (US3 review, rounds 1–7).
  const [text, setText] = useState(view.q);
  const href = listHref(view);
  // The typed q the request uses, and the address it belongs to. For any other address the
  // request uses that address's own q, so a q is never paired with another sort or filter.
  const [typed, setTyped] = useState({ q: trimPy(view.q), href });
  const requestQ = typed.href === href ? typed.q : trimPy(view.q);

  // Addresses this list wrote that haven't arrived yet, oldest first.
  const ours = useRef<string[]>([]);
  // Before paint and before the list query subscribes: an address the list didn't write
  // (Back, Forward, a link) replaces the text at once (US3 review round 8).
  useLayoutEffect(() => {
    const index = ours.current.indexOf(href);
    if (index >= 0) {
      ours.current = ours.current.slice(index + 1);
      return;
    }
    ours.current = [];
    rememberListAddress(href);
    setText(view.q);
    setTyped({ q: trimPy(view.q), href });
  }, [href, view.q]);

  const hrefNow = useRef(href);
  hrefNow.current = href;
  const onText = (value: string) => setText(value);
  useEffect(() => {
    const q = trimPy(text);
    if (!q) {
      setTyped({ q: "", href: hrefNow.current }); // clearing applies at once
      return;
    }
    const timer = window.setTimeout(
      () => setTyped({ q, href: hrefNow.current }),
      SEARCH_DEBOUNCE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [text]);

  const textNow = useRef(text);
  textNow.current = text;
  const commit = useCallback((change: ListChange = {}) => {
    const q = textNow.current;
    const next = writeListUrl((live) => ({
      q,
      ...(typeof change === "function" ? change(live) : change),
    }));
    if (!next) return;
    ours.current.push(next);
    setTyped({ q: trimPy(q), href: next });
  }, []);

  // A press anywhere else first writes the box's text, even where it doesn't take focus from
  // the box (e.g. a tap on iOS, a middle-click), so a link or tag keeps the search.
  useEffect(() => {
    const beforePress = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.('input[type="search"]')) return;
      if (urlQ(textNow.current) !== liveListView().q) commit();
    };
    document.addEventListener("pointerdown", beforePress, true);
    return () => document.removeEventListener("pointerdown", beforePress, true);
  }, [commit]);
  const params = useMemo(() => ({ ...listParamsOf(view), q: requestQ }), [view, requestQ]);

  const query = useInfiniteQuery({
    queryKey: noteKeys.listOf(params),
    queryFn: ({ pageParam, signal }) => notesApi.list(params, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
  });
  const tags = useQuery({ queryKey: tagKeys.all, queryFn: ({ signal }) => tagsApi.list(signal) });
  // null while loading; "" when the tag in the URL isn't one of ours (deleted, or an old link).
  // Cached data wins even when a background refetch failed (v5 then reports isError).
  const tagName = !view.tagId
    ? null
    : tags.data
      ? (tags.data.find((t) => t.id === view.tagId)?.name ?? "")
      : tags.isError
        ? "name unavailable"
        : null;

  const items = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const pinned = items.filter((n) => n.is_pinned);
  const others = view.pinnedOnly ? [] : items.filter((n) => !n.is_pinned);
  // Pinned notes come first, so the pinned view is complete once an unpinned note appears.
  const reachedUnpinned = items.some((n) => !n.is_pinned);
  const canLoadMore = query.hasNextPage && !(view.pinnedOnly && reachedUnpinned);
  const shown = pinned.length + others.length;
  const filtered = Boolean(params.q || params.tagId || view.pinnedOnly);

  const { fetchNextPage, isFetchingNextPage, isFetchNextPageError } = query;
  const sentinel = useRef<HTMLDivElement>(null);
  const queryClient = useQueryClient();
  // A rejected cursor (422, e.g. issued before an API update) can't succeed again: start over.
  const retryNextPage = () => {
    if (query.error instanceof ApiError && query.error.kind === "validation") {
      void queryClient.resetQueries({ queryKey: noteKeys.listOf(params), exact: true });
    } else void fetchNextPage();
  };
  useEffect(() => {
    const node = sentinel.current;
    // After a failed page only the "Try again" button retries: a new observer fires at once
    // while the end of the list is on screen, which would retry forever (US3 review).
    if (!node || !canLoadMore || isFetchNextPageError) return;
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && !isFetchingNextPage) void fetchNextPage();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [canLoadMore, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 p-4 sm:p-6">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-xl font-semibold tracking-tight">
          {view.pinnedOnly ? "Pinned notes" : "Notes"}
        </h1>
        {(shown > 0 || filtered) && <NewNoteButton />}
      </div>

      {/* Hidden only in the true empty state: unmounting while a new search loads would drop
          the box's focus and typing (US3 review round 2). */}
      {!(query.isSuccess && shown === 0 && !filtered) && (
        <ListControls view={view} tagName={tagName} text={text} onText={onText} onCommit={commit} />
      )}

      {query.isPending && (
        <ul aria-busy="true" aria-label="Loading notes" className="grid gap-2">
          {[0, 1, 2].map((i) => (
            <li key={i}>
              <Skeleton className="h-20 w-full" />
            </li>
          ))}
        </ul>
      )}

      {query.isError && shown === 0 && (
        <div role="alert" className="grid justify-items-start gap-2 rounded-md border p-4 text-sm">
          <p className="font-medium">Can&apos;t reach MyNotes</p>
          <p className="text-muted-foreground">Check your connection, then try again.</p>
          <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
            Try again
          </Button>
        </div>
      )}

      {query.isSuccess && shown === 0 && !filtered && (
        <section className="flex flex-1 flex-col items-center justify-center gap-3 py-12 text-center">
          <NotebookPen className="size-10 text-muted-foreground" aria-hidden="true" />
          <h2 className="text-lg font-semibold">No notes yet</h2>
          <p className="max-w-sm text-sm text-muted-foreground">
            Write your first note. Nothing is saved until you press Save.
          </p>
          <NewNoteButton />
        </section>
      )}

      {query.isSuccess && shown === 0 && filtered && (
        <div role="status" className="flex flex-col items-center gap-3 py-12 text-center">
          <SearchX className="size-10 text-muted-foreground" aria-hidden="true" />
          <p className="font-medium" dir="auto">
            {params.q ? `No notes match “${params.q}”` : "No notes match this filter"}
          </p>
          <Button variant="outline" asChild>
            <Link href={listHref({ sort: view.sort, order: view.order })}>
              Clear search and filter
            </Link>
          </Button>
        </div>
      )}

      {shown > 0 && (
        <div className="grid gap-6">
          <Group label="Pinned" notes={pinned} />
          <Group label={pinned.length > 0 ? "Others" : "All notes"} notes={others} />
        </div>
      )}

      {canLoadMore && (
        <div ref={sentinel} className="flex justify-center py-2">
          <Button
            variant="outline"
            onClick={() => void fetchNextPage()}
            disabled={isFetchingNextPage}
            aria-busy={isFetchingNextPage}
          >
            {isFetchingNextPage ? "Loading…" : "Load more"}
          </Button>
        </div>
      )}
      {query.isError && shown > 0 && (
        <p role="alert" className="text-center text-sm text-destructive">
          Couldn&apos;t load more notes.{" "}
          <button type="button" className="underline" onClick={retryNextPage}>
            Try again
          </button>
        </p>
      )}
    </main>
  );
}
