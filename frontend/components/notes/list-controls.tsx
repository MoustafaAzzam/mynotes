"use client";

/**
 * Search, sort and active-filter controls for the notes list (T093; FR-SEARCH-01, FR-SORT-*;
 * research R21). Sort, order and filters live in the URL query, so they survive navigation and
 * reloads. The search text stays in the box: typing searches after 300 ms of quiet (the older
 * request is aborted), Enter at once. It never touches the address (owner decision after the
 * US3 review, 2026-12-05), which removes every race between typing and navigation.
 */
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Search, X } from "lucide-react";
import { useId } from "react";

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
 * Writes the list settings to the address in place, inside the user's own event (a sort,
 * order or filter control). `/app` renders nothing from its query on the server, and Next.js
 * syncs `useSearchParams` with the History API. `change` is applied over the live address, so
 * two quick clicks are two changes.
 */
export function writeListUrl(change: (live: ListView) => Partial<ListView>): void {
  if (window.location.pathname !== "/app") return;
  const live = readListView(new URLSearchParams(window.location.search));
  const next = listHref({ ...live, ...change(live) });
  if (next === window.location.pathname + window.location.search) return;
  try {
    window.history.replaceState(null, "", next);
  } catch {
    // Refused (e.g. Safari's rate limit on rapid clicks): the next change writes again.
  }
}

export function ListControls({
  view,
  tagName,
  text,
  onText,
  onSubmit,
}: {
  view: ListView;
  tagName: string | null;
  /** The search box's text (owned by the list). */
  text: string;
  onText: (text: string) => void;
  /** Search now with the box's text, without the 300 ms wait (Enter, or any control). */
  onSubmit: () => void;
}) {
  const searchId = useId();
  const sortId = useId();
  // Each control also applies the typed text at once, so one request carries both changes.
  const change = (fn: Parameters<typeof writeListUrl>[0]) => {
    onSubmit();
    writeListUrl(fn);
  };
  const setSort = (sort: NoteSort) => change(() => ({ sort }));
  const toggleOrder = () => change((live) => ({ order: live.order === "asc" ? "desc" : "asc" }));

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
            onKeyDown={(e) => {
              // Not the Enter that confirms an IME composition (e.g. Japanese, Chinese); Safari
              // reports that one as keyCode 229 after compositionend.
              const composing = e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229;
              if (e.key === "Enter" && !composing) onSubmit();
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
            onClick={() => change(() => ({ tagId: null, pinnedOnly: false }))}
          >
            <X className="size-4" aria-hidden="true" />
            Clear filter
          </Button>
        </div>
      )}
    </div>
  );
}
