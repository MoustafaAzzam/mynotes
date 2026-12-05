"use client";

/**
 * Search, sort and active-filter controls for the notes list (T093; FR-SEARCH-01, FR-SORT-*;
 * research R21). The state lives in the URL query, so it survives navigation and reloads.
 * Typing updates the URL after 300 ms of quiet, in place (History API); the list query for the
 * previous text is aborted by TanStack Query when its key changes.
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
 * Replace the list's URL in place. `/app` renders nothing from the query on the server, so a
 * `router.replace` round trip isn't needed: Next.js syncs `useSearchParams` with the History
 * API at once. The URL therefore never lags behind the controls, and a late update can't
 * overwrite newer typing (US3 review, rounds 1–2).
 */
function showInUrl(view: ListView): string {
  const href = listHref(view);
  window.history.replaceState(null, "", href);
  return readListView(new URL(href, window.location.origin).searchParams).q;
}

export function ListControls({ view, tagName }: { view: ListView; tagName: string | null }) {
  const searchId = useId();
  const sortId = useId();
  const [text, setText] = useState(view.q);
  // The `q` the URL shows because of this box (blank and over-long text are normalized there).
  const shownQ = useRef(view.q);

  // Back/Forward or a link changed `q`: show it in the box.
  useEffect(() => {
    if (view.q !== shownQ.current) {
      shownQ.current = view.q;
      setText(view.q);
    }
  }, [view.q]);

  // Every control writes the box's current text too, so a pending search is never dropped.
  const update = (change: Partial<ListView>) => {
    shownQ.current = showInUrl({ ...view, q: text, ...change });
  };

  useEffect(() => {
    if (text === shownQ.current) return;
    const timer = window.setTimeout(() => {
      shownQ.current = showInUrl({ ...view, q: text });
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [text, view]);

  const setSort = (sort: NoteSort) => update({ sort });
  const toggleOrder = () => update({ order: view.order === "asc" ? "desc" : "asc" });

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
            onChange={(e) => setText(e.target.value)}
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
