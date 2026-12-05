"use client";

/**
 * Search, sort and active-filter controls for the notes list (T093; FR-SEARCH-01, FR-SORT-*;
 * research R21). The state lives in the URL query, so it survives navigation and reloads.
 * Typing changes the request after 300 ms of quiet (the older request is aborted); the address
 * takes the text on Enter, on leaving the box, or with a sort or filter change.
 */
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Search, X } from "lucide-react";
import { useId } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { NoteSort } from "@/lib/api/notes";
import { listHref, type ListView, QUERY_MAX, readListView } from "@/lib/notes/list-params";
import { trimPy } from "@/lib/text";

export const SEARCH_DEBOUNCE_MS = 300;

const SORT_LABELS: Record<NoteSort, string> = {
  updated_at: "Last modified",
  created_at: "Date created",
  title: "Title",
};

/**
 * The list address last asked for. Next.js applies a `replaceState` address to its router
 * before the browser's own call, so after a refused call (rate limit) the router is ahead of
 * `window.location`; later writes build on this, not on the stale location (round 8).
 */
let lastListAddress: string | null = null;

/** Called when an address arrives from outside (Back, Forward, a link, first render). */
export function rememberListAddress(href: string): void {
  lastListAddress = href;
}

/** The list as last asked for. */
export function liveListView(): ListView {
  const base =
    window.location.pathname === "/app"
      ? (lastListAddress ?? window.location.pathname + window.location.search)
      : window.location.pathname + window.location.search;
  return readListView(new URL(base, window.location.origin).searchParams);
}

/** A change to the list, or a function of the current list (e.g. toggling the order). */
export type ListChange = Partial<ListView> | ((live: ListView) => Partial<ListView>);

/**
 * Writes the list address in place, synchronously, inside the user's own event (Enter,
 * leaving the box, a press elsewhere, a sort or filter control). `/app` renders nothing from
 * its query on the server, and Next.js syncs `useSearchParams` with the History API. There
 * are no delayed or repeated writes: Next.js treats `replaceState` as a navigation that
 * cancels one still loading, and browsers limit how often it may run (US3 review, rounds
 * 1–8). Returns the address asked for, or null when there is nothing to write.
 */
export function writeListUrl(change: ListChange): string | null {
  if (window.location.pathname !== "/app") return null;
  const live = liveListView();
  const resolved = typeof change === "function" ? change(live) : change;
  const next = listHref({ ...live, ...resolved, q: urlQ(resolved.q ?? live.q) });
  if (next === listHref(live)) return null;
  lastListAddress = next;
  try {
    window.history.replaceState(null, "", next);
  } catch {
    // Refused (rate limit): the router has it already, and the next write builds on it.
  }
  return next;
}

/** The `q` the URL shows for this text (blank text is dropped, long text cut at 200). */
export function urlQ(text: string): string {
  return trimPy(text) ? [...text].slice(0, QUERY_MAX).join("") : "";
}

export function ListControls({
  view,
  tagName,
  text,
  onText,
  onCommit,
}: {
  view: ListView;
  tagName: string | null;
  /** The search box's text (owned by the list). */
  text: string;
  onText: (text: string) => void;
  /** Write the box's text, plus this change, to the address. */
  onCommit: (change?: ListChange) => void;
}) {
  const searchId = useId();
  const sortId = useId();
  const setSort = (sort: NoteSort) => onCommit({ sort });
  // From the list as last asked for, so two quick clicks are two toggles.
  const toggleOrder = () => onCommit((live) => ({ order: live.order === "asc" ? "desc" : "asc" }));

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
            onChange={(e) => onText(e.target.value)}
            onBlur={() => onCommit()}
            onKeyDown={(e) => {
              // Not the Enter that confirms an IME composition (e.g. Japanese, Chinese).
              if (e.key === "Enter" && !e.nativeEvent.isComposing) onCommit();
            }}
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
            onClick={() => onCommit({ tagId: null, pinnedOnly: false })}
          >
            <X className="size-4" aria-hidden="true" />
            Clear filter
          </Button>
        </div>
      )}
    </div>
  );
}
