"use client";

/**
 * Search, sort and active-filter controls for the notes list (T093; FR-SEARCH-01, FR-SORT-*;
 * research R21). The state lives in the URL query, so it survives navigation and reloads.
 * Typing updates the URL at once, in place (History API); the list request waits for 300 ms of
 * quiet, and the request for older text is aborted by TanStack Query when its key changes.
 */
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Search, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { NoteSort } from "@/lib/api/notes";
import { listHref, type ListView, QUERY_MAX, readListView } from "@/lib/notes/list-params";

export const SEARCH_DEBOUNCE_MS = 300;

const SORT_LABELS: Record<NoteSort, string> = {
  updated_at: "Last modified",
  created_at: "Date created",
  title: "Title",
};

/**
 * Write the list's URL in place, at once. `/app` renders nothing from its query on the server,
 * and Next.js syncs `useSearchParams` with the History API, so no `router.replace` round trip
 * is needed. Writes happen only inside a user's own input event on this page, never from a
 * timer: Next.js treats `replaceState` as a navigation that cancels one still loading, so a
 * delayed write could swallow a click or Back (US3 review, rounds 1–4). The 300 ms debounce
 * applies to the list request instead (note-list.tsx).
 */
function writeUrl(view: ListView): string {
  const href = listHref(view);
  const here = window.location.pathname + window.location.search;
  if (window.location.pathname === "/app" && href !== here) {
    window.history.replaceState(null, "", href);
  }
  return href;
}

/** The `q` the URL shows for this text (blank text is dropped, long text cut at 200). */
function urlQ(text: string): string {
  return text.trim() ? [...text].slice(0, QUERY_MAX).join("") : "";
}

export function ListControls({ view, tagName }: { view: ListView; tagName: string | null }) {
  const searchId = useId();
  const sortId = useId();
  const [text, setText] = useState(view.q);
  // The list address this component last wrote; any other address came from outside (Back,
  // Forward, a link) and is shown as is.
  const href = listHref(view);
  const written = useRef(href);
  useEffect(() => {
    if (href !== written.current) {
      written.current = href;
      setText(readListView(new URL(href, window.location.origin).searchParams).q);
    }
  }, [href]);

  // Changes build on the address just written, not on `view`, which updates a moment later.
  const update = (change: Partial<ListView>) => {
    const base = readListView(new URL(written.current, window.location.origin).searchParams);
    written.current = writeUrl({ ...base, ...change });
  };
  const onSearch = (value: string) => {
    setText(value);
    update({ q: urlQ(value) });
  };
  const setSort = (sort: NoteSort) => update({ sort });
  const toggleOrder = () =>
    update({
      order:
        readListView(new URL(written.current, window.location.origin).searchParams).order === "asc"
          ? "desc"
          : "asc",
    });

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1">
          <label htmlFor={searchId} className="sr-only">
            Search notes
          </label>
          <Search
            className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            id={searchId}
            type="search"
            dir="auto"
            value={text}
            maxLength={QUERY_MAX}
            placeholder="Search notes"
            onChange={(e) => onSearch(e.target.value)}
            className="ps-8"
          />
        </div>
        <label htmlFor={sortId} className="sr-only">
          Sort by
        </label>
        <select
          id={sortId}
          value={view.sort}
          onChange={(e) => setSort(e.target.value as NoteSort)}
          className="h-9 rounded-md border bg-background px-2 text-sm"
        >
          {(Object.keys(SORT_LABELS) as NoteSort[]).map((s) => (
            <option key={s} value={s}>
              {SORT_LABELS[s]}
            </option>
          ))}
        </select>
        <Button
          type="button"
          variant="outline"
          size="icon"
          onClick={toggleOrder}
          aria-label={view.order === "asc" ? "Ascending order" : "Descending order"}
          title={view.order === "asc" ? "Ascending" : "Descending"}
        >
          {view.order === "asc" ? (
            <ArrowUpNarrowWide className="size-4" aria-hidden="true" />
          ) : (
            <ArrowDownWideNarrow className="size-4" aria-hidden="true" />
          )}
        </Button>
      </div>
      {(view.tagId || view.pinnedOnly) && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">Showing</span>
          {view.pinnedOnly && <span className="font-medium">Pinned notes</span>}
          {view.tagId && (
            <span className="font-medium" dir="auto">
              Tag: {tagName === null ? "…" : tagName || "deleted tag"}
            </span>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => update({ tagId: null, pinnedOnly: false })}
          >
            <X className="size-4" aria-hidden="true" />
            Clear filter
          </Button>
        </div>
      )}
    </div>
  );
}
