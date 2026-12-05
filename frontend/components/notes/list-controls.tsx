"use client";

/**
 * Search, sort and active-filter controls for the notes list (T093; FR-SEARCH-01, FR-SORT-*;
 * research R21). The state lives in the URL query, so it survives navigation and reloads.
 * Typing updates the URL after 300 ms of quiet; the list query for the previous text is
 * aborted by TanStack Query when its key changes.
 */
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Search, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";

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

export function ListControls({ view, tagName }: { view: ListView; tagName: string | null }) {
  const router = useRouter();
  const searchId = useId();
  const sortId = useId();
  const [text, setText] = useState(view.q);
  const lastPushed = useRef(view.q);
  // Values pushed to the URL that it hasn't shown yet. Each `router.replace` waits for a server
  // render, so the URL can lag behind the box by more than one push (US3 review).
  const inFlight = useRef<string[]>([]);

  // Back/Forward or a link changed `q`: show it. One of our own pushes arriving late is not a
  // change: it must not overwrite what was typed since.
  useEffect(() => {
    const ours = inFlight.current.indexOf(view.q);
    if (ours >= 0) {
      inFlight.current = inFlight.current.slice(ours + 1);
      return;
    }
    if (view.q !== lastPushed.current) {
      inFlight.current = [];
      lastPushed.current = view.q;
      setText(view.q);
    }
  }, [view.q]);

  useEffect(() => {
    if (text === lastPushed.current) return;
    const timer = window.setTimeout(() => {
      lastPushed.current = text;
      inFlight.current.push(text);
      router.replace(listHref({ ...view, q: text }), { scroll: false });
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [text, view, router]);

  const setSort = (sort: NoteSort) =>
    router.replace(listHref({ ...view, sort }), { scroll: false });
  const toggleOrder = () =>
    router.replace(listHref({ ...view, order: view.order === "asc" ? "desc" : "asc" }), {
      scroll: false,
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
            onClick={() =>
              router.replace(listHref({ ...view, tagId: null, pinnedOnly: false }), {
                scroll: false,
              })
            }
          >
            <X className="size-4" aria-hidden="true" />
            Clear filter
          </Button>
        </div>
      )}
    </div>
  );
}
