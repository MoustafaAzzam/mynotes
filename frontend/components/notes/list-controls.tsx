"use client";

/**
 * Search, sort and active-filter controls for the notes list (T093; FR-SEARCH-01, FR-SORT-*;
 * research R21). The state lives in the URL query, so it survives navigation and reloads.
 * Typing updates the URL in place (History API, rate-limited); the list request waits for 300 ms
 * of quiet typing, and the request for older text is aborted when its query key changes.
 */
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Search, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";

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

/** Writes at most this often: browsers limit `replaceState` (Safari: ~100 per 10 s). */
const WRITE_GAP_MS = 120;

/**
 * When the box was last typed in, and under which sort and filter, so the list waits 300 ms
 * for typing only (not for Back/Forward or links) and never mixes an old `q` with a new sort.
 */
export const lastTyped = { at: -Infinity, rest: "" };

/** The list settings other than `q`. */
export function restOf(view: Pick<ListView, "tagId" | "sort" | "order" | "pinnedOnly">): string {
  return `${view.tagId}|${view.sort}|${view.order}|${view.pinnedOnly}`;
}

/** The `q` the URL shows for this text (blank text is dropped, long text cut at 200). */
function urlQ(text: string): string {
  return trimPy(text) ? [...text].slice(0, QUERY_MAX).join("") : "";
}

function hereHref(): string {
  return window.location.pathname + window.location.search;
}

/**
 * Writes the list address in place (US3 review, rounds 1–5). `/app` renders nothing from its
 * query on the server, and Next.js syncs `useSearchParams` with the History API, so no
 * `router.replace` round trip is needed. Next.js treats `replaceState` as a navigation that
 * cancels one still loading, so:
 * - writes are rate-limited, and the latest one is flushed before any click or key elsewhere
 *   on the page, i.e. before anything the user does can start a navigation;
 * - Back/Forward (popstate) drops a write not made yet, and nothing is written off `/app`;
 * - a write the browser refuses is kept and tried again at the next flush.
 * Typing while a clicked link is still loading cancels that link: the last action wins, as
 * when typing an address while a page loads.
 */
function useListUrl(searchBox: React.RefObject<HTMLInputElement | null>) {
  const pending = useRef<string | null>(null);
  const lastAt = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  // Written but not yet seen in `useSearchParams`, oldest first.
  const unseen = useRef<string[]>([]);

  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    const href = pending.current;
    if (href === null) return;
    if (window.location.pathname !== "/app") {
      pending.current = null;
      return;
    }
    if (href !== hereHref()) {
      // Before the call: Next.js applies the address to the router before the browser's own
      // replaceState, so it arrives even when the browser refuses the write.
      unseen.current.push(href);
      try {
        window.history.replaceState(null, "", href);
      } catch {
        // Refused (rate limit): kept, and tried again shortly or at the next flush.
        timer.current = window.setTimeout(flush, WRITE_GAP_MS);
        return;
      }
    }
    pending.current = null;
    lastAt.current = performance.now();
  }, []);

  const write = useCallback(
    (href: string) => {
      pending.current = href;
      const wait = lastAt.current + WRITE_GAP_MS - performance.now();
      if (wait <= 0) flush();
      else timer.current ??= window.setTimeout(flush, wait);
    },
    [flush],
  );

  useEffect(() => {
    const beforeAction = (event: Event) => {
      if (event.target !== searchBox.current) flush();
    };
    const drop = () => {
      window.clearTimeout(timer.current);
      timer.current = undefined;
      pending.current = null;
    };
    const onPopState = () => {
      drop();
      unseen.current = []; // whatever arrives now is the restored entry, not ours
      lastTyped.at = -Infinity; // Back/Forward applies at once, without the typing wait
    };
    // Capture phase, so the write lands before the target's own handler can navigate. `click`
    // covers activation without a pointer (e.g. screen readers).
    document.addEventListener("pointerdown", beforeAction, true);
    document.addEventListener("keydown", beforeAction, true);
    document.addEventListener("click", beforeAction, true);
    window.addEventListener("popstate", onPopState);
    return () => {
      document.removeEventListener("pointerdown", beforeAction, true);
      document.removeEventListener("keydown", beforeAction, true);
      document.removeEventListener("click", beforeAction, true);
      window.removeEventListener("popstate", onPopState);
      drop(); // unmounting means leaving the list: nothing more to write
    };
  }, [flush, searchBox]);

  /** True when `href` (from `useSearchParams`) is one of ours arriving; false if from outside. */
  const isOurs = useCallback((href: string) => {
    const index = unseen.current.indexOf(href);
    if (index < 0) return false;
    unseen.current = unseen.current.slice(index + 1);
    return true;
  }, []);

  /** The list as last asked for: the pending write, else the live address. */
  const current = useCallback(
    (): ListView =>
      readListView(new URL(pending.current ?? hereHref(), window.location.origin).searchParams),
    [],
  );

  return { write, isOurs, current };
}

export function ListControls({ view, tagName }: { view: ListView; tagName: string | null }) {
  const searchId = useId();
  const sortId = useId();
  const searchBox = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(view.q);
  const url = useListUrl(searchBox);

  // Back, Forward or a link changed the address: it is the truth, including `q`.
  const href = listHref(view);
  const seen = useRef(href);
  useEffect(() => {
    // Always consult `unseen`, even for an unchanged address: batched writes can end where
    // they started, and their entries must not linger (round 6).
    const ours = url.isOurs(href);
    if (href === seen.current) return;
    seen.current = href;
    if (!ours) setText(view.q);
  }, [href, view.q, url]);

  // Every change keeps the box's current text, so a pending search is never dropped.
  const update = (change: Partial<ListView>, typed = text) => {
    const next = listHref({ ...url.current(), q: urlQ(typed), ...change });
    url.write(next);
    return next;
  };
  const onSearch = (value: string) => {
    setText(value);
    lastTyped.at = performance.now();
    lastTyped.rest = restOf(url.current());
    update({}, value);
  };
  const setSort = (sort: NoteSort) => update({ sort });
  const toggleOrder = () => update({ order: url.current().order === "asc" ? "desc" : "asc" });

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
            ref={searchBox}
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
