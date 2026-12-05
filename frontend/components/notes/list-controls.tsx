"use client";

/**
 * Search, sort and active-filter controls for the notes list (T093; FR-SEARCH-01, FR-SORT-*;
 * research R21). The state lives in the URL query, so it survives navigation and reloads.
 * Typing updates the URL after 300 ms of quiet, in place (History API); the list query for the
 * previous text is aborted by TanStack Query when its key changes.
 */
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Search, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { NoteSort } from "@/lib/api/notes";
import { listHref, type ListView, QUERY_MAX } from "@/lib/notes/list-params";

export const SEARCH_DEBOUNCE_MS = 300;

const SORT_LABELS: Record<NoteSort, string> = {
  updated_at: "Last modified",
  created_at: "Date created",
  title: "Title",
};

/**
 * Replace the list's URL in place. `/app` renders nothing from the query on the server, so a
 * `router.replace` round trip isn't needed: Next.js syncs `useSearchParams` with the History
 * API at once, so the URL never lags behind the controls (US3 review, rounds 1–2).
 *
 * Next.js treats `replaceState` as a navigation that cancels one still loading (Next 15.5
 * action queue), so a write must never land after the user clicked a link (round 3): a click
 * on any link cancels the pending search write, and an unchanged address is never written.
 */
function writeUrl(view: ListView): string {
  const href = listHref(view);
  if (href !== window.location.pathname + window.location.search) {
    window.history.replaceState(null, "", href);
  }
  return href;
}

/** The `q` the URL would show for this text (blank and over-long text are normalized). */
function urlQ(text: string): string {
  return text.trim() ? [...text].slice(0, QUERY_MAX).join("") : "";
}

export function ListControls({ view, tagName }: { view: ListView; tagName: string | null }) {
  const searchId = useId();
  const sortId = useId();
  const [text, setText] = useState(view.q);
  // The list address this component last wrote; any other address came from outside.
  const written = useRef(listHref(view));
  const timer = useRef<number | undefined>(undefined);
  const latest = useRef(view);
  latest.current = view;

  const cancelPending = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  }, []);

  // Back/Forward or a link changed the address: it is the truth, including `q`. Drop any
  // search that hadn't been written yet.
  const href = listHref(view);
  useEffect(() => {
    if (href !== written.current) {
      cancelPending();
      written.current = href;
      setText(latest.current.q);
    }
  }, [href, cancelPending]);

  // Following any link cancels a pending write, so it can't cancel that navigation.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if ((event.target as Element | null)?.closest?.("a[href]")) cancelPending();
    };
    document.addEventListener("click", onClick, true);
    return () => {
      document.removeEventListener("click", onClick, true);
      cancelPending();
    };
  }, [cancelPending]);

  // Every control writes the box's current text too, so a pending search is never dropped.
  const update = (change: Partial<ListView>) => {
    cancelPending();
    written.current = writeUrl({ ...latest.current, q: urlQ(text), ...change });
  };

  useEffect(() => {
    cancelPending();
    if (urlQ(text) === latest.current.q) return;
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      written.current = writeUrl({ ...latest.current, q: urlQ(text) });
    }, SEARCH_DEBOUNCE_MS);
    return cancelPending;
  }, [text, cancelPending]);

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
