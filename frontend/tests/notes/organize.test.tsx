/**
 * T085 — the notes list's search, sort, filter and paging (FR-SEARCH-01, FR-SORT-*, FR-PIN-01,
 * FR-LIST-01; ui-states #1, #2, #3). Pin/color/tag changes in the editor are covered in
 * tests/editor/note-editor.test.tsx.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";

import { NoteList } from "@/components/notes/note-list";
import { ApiError } from "@/lib/api/client";
import type { NotePage, NoteSummary } from "@/lib/api/notes";
import { listHref, readListView } from "@/lib/notes/list-params";
import { rememberSearch } from "@/lib/notes/search-memory";

const api = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), create: vi.fn(), save: vi.fn() }));
vi.mock("@/lib/api/notes", () => ({
  notesApi: api,
  DEFAULT_LIST_PARAMS: { q: "", tagId: null, sort: "updated_at", order: "desc" },
  noteKeys: {
    all: ["notes"],
    list: () => ["notes", "list"],
    listOf: (p: unknown) => ["notes", "list", p],
    detail: (id: string) => ["notes", "detail", id],
  },
}));
const tagsApi = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock("@/lib/api/tags", () => ({ tagsApi, tagKeys: { all: ["tags"] } }));

// A URL the test controls. The list controls replace it through the History API (as Next.js
// syncs it); `navigate` stands for Back/Forward or a link.
const url = vi.hoisted(() => ({ search: "", listeners: new Set<() => void>() }));
const router = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn((href: string) => {
    url.search = href.includes("?") ? href.slice(href.indexOf("?") + 1) : "";
    url.listeners.forEach((l) => l());
  }),
  back: vi.fn(),
  refresh: vi.fn(),
  prefetch: vi.fn(),
  forward: vi.fn(),
}));
vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useRouter: () => router,
    usePathname: () => "/app",
    useSearchParams: () => {
      const search = useSyncExternalStore(
        (l) => {
          url.listeners.add(l);
          return () => url.listeners.delete(l);
        },
        () => url.search,
      );
      return new URLSearchParams(search);
    },
  };
});

function summary(id: number, overrides: Partial<NoteSummary> = {}): NoteSummary {
  return {
    id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    title: `Note ${id}`,
    snippet: `body ${id}`,
    is_pinned: false,
    color: null,
    tags: [],
    attachment_count: 0,
    version: 1,
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-02T10:00:00Z",
    ...overrides,
  };
}

const page = (items: NoteSummary[], next_cursor: string | null = null): NotePage => ({
  items,
  next_cursor,
});

function renderList() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return render(<NoteList />, { wrapper });
}

function setUrl(href: string) {
  window.history.pushState(null, "", href);
  url.search = href.includes("?") ? href.slice(href.indexOf("?") + 1) : "";
  act(() => url.listeners.forEach((l) => l()));
}
const navigate = setUrl;
let replaceState: MockInstance<History["replaceState"]>;
const lastHref = () => replaceState.mock.lastCall?.[2];

beforeEach(() => {
  vi.clearAllMocks();
  rememberSearch(""); // the tab's remembered search: none carried over between tests
  url.search = "";
  const real = window.history.replaceState.bind(window.history);
  real(null, "", "/app");
  replaceState = vi
    .spyOn(window.history, "replaceState")
    .mockImplementation((state, unused, href) => {
      real(state, unused, href); // the address really changes, as in the browser
      url.search = String(href).includes("?") ? String(href).split("?")[1]! : "";
      url.listeners.forEach((l) => l());
    });
  tagsApi.list.mockResolvedValue([
    { id: "7a000000-0000-4000-8000-000000000001", name: "work", note_count: 1, created_at: "" },
  ]);
});
afterEach(() => {
  vi.useRealTimers();
  replaceState.mockRestore();
});

describe("URL list state", () => {
  it("reads and writes tag, sort, order and the pinned view; q is never in the URL", () => {
    const tag = "7a000000-0000-4000-8000-000000000001";
    const view = readListView(
      new URLSearchParams(`q=milk&tag=${tag}&sort=title&order=asc&view=pinned`),
    );
    expect(view).toEqual({ tagId: tag, sort: "title", order: "asc", pinnedOnly: true });
    expect(listHref(view)).toBe(`/app?tag=${tag}&sort=title&order=asc&view=pinned`);
    expect(listHref({ sort: "updated_at", order: "desc" })).toBe("/app");
    expect(readListView(new URLSearchParams("sort=color&order=up&tag=x"))).toMatchObject({
      sort: "updated_at",
      order: "desc",
      tagId: null,
    });
  });

  it("shows the pinned group first, with display-only pin, color and tags", async () => {
    api.list.mockResolvedValue(
      page([
        summary(1, { is_pinned: true, color: "green", tags: [{ id: "t", name: "work" }] }),
        summary(2),
      ]),
    );
    renderList();
    const pinned = await screen.findByRole("list", { name: "Pinned notes" });
    expect(within(pinned).getByText("Note 1")).toBeInTheDocument();
    expect(within(pinned).getByRole("img", { name: "Pinned" })).toBeInTheDocument();
    expect(within(pinned).getByRole("img", { name: "Color: green" })).toBeInTheDocument();
    expect(within(pinned).getByText("work")).toBeInTheDocument();
    expect(
      within(screen.getByRole("list", { name: "Notes" })).getByText("Note 2"),
    ).toBeInTheDocument();
    // Display-only: no pin or color controls in the list.
    expect(screen.queryByRole("button", { name: /pin/i })).not.toBeInTheDocument();
  });

  it("typing searches after 300 ms and never touches the address; Enter searches at once", async () => {
    const signals: AbortSignal[] = [];
    api.list.mockImplementation((params: { q: string }, _cursor: null, signal: AbortSignal) => {
      signals.push(signal);
      if (params.q === "") return Promise.resolve(page([summary(1), summary(2)]));
      return new Promise<NotePage>(() => undefined); // never answers: replaced by the next query
    });
    renderList();
    const box = await screen.findByRole("searchbox", { name: "Search notes" });
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(1));

    await userEvent.type(box, "mi");
    const typedAt = performance.now();
    expect(api.list).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(api.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: "mi" }),
        null,
        expect.anything(),
      ),
    );
    expect(performance.now() - typedAt).toBeGreaterThanOrEqual(250);
    expect(api.list).toHaveBeenCalledTimes(2);

    await userEvent.type(box, "lk");
    await waitFor(() =>
      expect(api.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: "milk" }),
        null,
        expect.anything(),
      ),
    );
    expect(api.list).toHaveBeenCalledTimes(3); // not one per key
    await waitFor(() => expect(signals[1]?.aborted).toBe(true)); // "mi" was aborted

    // Enter searches without the wait.
    await userEvent.type(box, "y");
    const before = performance.now();
    await userEvent.keyboard("{Enter}");
    await waitFor(() =>
      expect(api.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: "milky" }),
        null,
        expect.anything(),
      ),
    );
    expect(performance.now() - before).toBeLessThan(250);
    expect(replaceState).not.toHaveBeenCalled(); // the search is never in the address
  });

  it("changes sort and order through the URL", async () => {
    api.list.mockResolvedValue(page([summary(1)]));
    renderList();
    const sort = await screen.findByRole("combobox", { name: "Sort by" });
    await userEvent.selectOptions(sort, "title");
    await waitFor(() => expect(lastHref()).toBe("/app?sort=title"));
    await userEvent.click(screen.getByRole("button", { name: "Descending order" }));
    await waitFor(() => expect(lastHref()).toBe("/app?sort=title&order=asc"));
    await waitFor(() =>
      expect(api.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ sort: "title", order: "asc" }),
        null,
        expect.anything(),
      ),
    );
  });

  it("says when nothing matches; Clear search and filter empties the box", async () => {
    api.list.mockImplementation((params: { q: string }) =>
      Promise.resolve(params.q ? page([]) : page([summary(1)])),
    );
    renderList();
    const box = await screen.findByRole("searchbox", { name: "Search notes" });
    await userEvent.type(box, "zebra{Enter}");
    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("No notes match “zebra”");
    const clear = within(status).getByRole("link", { name: "Clear search and filter" });
    expect(clear).toHaveAttribute("href", "/app");
    expect(screen.queryByText("No notes yet")).not.toBeInTheDocument();
    clear.addEventListener("click", (e) => e.preventDefault()); // no navigation in jsdom
    await userEvent.click(clear);
    expect(box).toHaveValue("");
    expect(await screen.findByText("Note 1")).toBeInTheDocument();
  });

  it("shows the tag filter by name and keeps it in the list request", async () => {
    window.history.pushState(null, "", "/app?tag=7a000000-0000-4000-8000-000000000001");
    url.search = "tag=7a000000-0000-4000-8000-000000000001";
    api.list.mockResolvedValue(page([summary(1)]));
    renderList();
    expect(await screen.findByText("Tag: work")).toBeInTheDocument();
    expect(api.list).toHaveBeenCalledWith(
      expect.objectContaining({ tagId: "7a000000-0000-4000-8000-000000000001" }),
      null,
      expect.anything(),
    );
    await userEvent.click(screen.getByRole("button", { name: "Clear filter" }));
    await waitFor(() => expect(lastHref()).toBe("/app"));
  });

  it("loads the next page with the cursor", async () => {
    api.list.mockImplementation((_p: unknown, cursor: string | null) =>
      Promise.resolve(cursor ? page([summary(3)]) : page([summary(1), summary(2)], "c1")),
    );
    renderList();
    await userEvent.click(await screen.findByRole("button", { name: "Load more" }));
    expect(await screen.findByText("Note 3")).toBeInTheDocument();
    expect(api.list).toHaveBeenLastCalledWith(expect.anything(), "c1", expect.anything());
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
  });

  it("a failed next page is not retried automatically, only with Try again", async () => {
    const observers: { cb: IntersectionObserverCallback }[] = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(cb: IntersectionObserverCallback) {
          observers.push({ cb });
          // Like a browser: a new observer reports the visible sentinel at once.
          queueMicrotask(() =>
            cb([{ isIntersecting: true } as IntersectionObserverEntry], this as never),
          );
        }
        observe() {}
        disconnect() {}
      },
    );
    api.list.mockImplementation((_p: unknown, cursor: string | null) =>
      cursor
        ? new Promise((_, reject) => setTimeout(() => reject(new Error("503")), 20)) // a real round trip
        : Promise.resolve(page([summary(1), summary(2)], "c1")),
    );
    renderList();
    await screen.findByText("Note 1");
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 200));
    expect(api.list).toHaveBeenCalledTimes(2); // no loop of retries
    vi.unstubAllGlobals();
  });

  it("sort and filter changes keep the search; only they reach the address", async () => {
    api.list.mockResolvedValue(page([summary(1)]));
    renderList();
    const box = await screen.findByRole("searchbox", { name: "Search notes" });
    await userEvent.type(box, "abc{Enter}");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Sort by" }), "title");
    expect(lastHref()).toBe("/app?sort=title");
    await waitFor(() =>
      expect(api.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: "abc", sort: "title" }),
        null,
        expect.anything(),
      ),
    );
    navigate("/app?view=pinned&sort=title"); // e.g. the sidebar's Pinned link
    expect(box).toHaveValue("abc");
  });

  it("the search is remembered when leaving the list and coming back", async () => {
    api.list.mockResolvedValue(page([summary(1)]));
    const first = renderList();
    await userEvent.type(await screen.findByRole("searchbox", { name: "Search notes" }), "kept");
    first.unmount(); // e.g. opening a note
    renderList();
    expect(await screen.findByRole("searchbox", { name: "Search notes" })).toHaveValue("kept");
    await waitFor(() =>
      expect(api.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: "kept" }),
        null,
        expect.anything(),
      ),
    );
  });

  it("the Enter that confirms an IME composition doesn't search early", async () => {
    api.list.mockResolvedValue(page([summary(1)]));
    renderList();
    const box = await screen.findByRole("searchbox", { name: "Search notes" });
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(1));
    await userEvent.type(box, "nihon");
    fireEvent.keyDown(box, { key: "Enter", isComposing: true });
    await new Promise((r) => setTimeout(r, 100));
    expect(api.list).toHaveBeenCalledTimes(1); // still waiting for the 300 ms
  });

  it("a sort change applies the typed text at once: one request, no flash of old results", async () => {
    api.list.mockResolvedValue(page([summary(1)]));
    renderList();
    const box = await screen.findByRole("searchbox", { name: "Search notes" });
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(1));
    await userEvent.type(box, "abc");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Sort by" }), "title");
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    expect(api.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ q: "abc", sort: "title" }),
      null,
      expect.anything(),
    );
    await new Promise((r) => setTimeout(r, 400));
    expect(api.list).toHaveBeenCalledTimes(2); // no q="" + sort=title request first
  });

  it("Safari's IME-confirming Enter (keyCode 229) doesn't search early", async () => {
    api.list.mockResolvedValue(page([summary(1)]));
    renderList();
    const box = await screen.findByRole("searchbox", { name: "Search notes" });
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(1));
    await userEvent.type(box, "nihon");
    fireEvent.keyDown(box, { key: "Enter", keyCode: 229 });
    await new Promise((r) => setTimeout(r, 100));
    expect(api.list).toHaveBeenCalledTimes(1);
  });

  it("a Ctrl-click on Clear search and filter (new tab) keeps this tab's search", async () => {
    api.list.mockImplementation((params: { q: string }) =>
      Promise.resolve(params.q ? page([]) : page([summary(1)])),
    );
    renderList();
    const box = await screen.findByRole("searchbox", { name: "Search notes" });
    await userEvent.type(box, "zebra{Enter}");
    const clear = await screen.findByRole("link", { name: "Clear search and filter" });
    clear.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(clear, { ctrlKey: true });
    expect(box).toHaveValue("zebra");
  });

  it("two quick order clicks are two toggles", async () => {
    api.list.mockResolvedValue(page([summary(1)]));
    renderList();
    await screen.findByRole("searchbox", { name: "Search notes" });
    await userEvent.click(screen.getByRole("button", { name: "Descending order" }));
    expect(lastHref()).toBe("/app?order=asc");
    await userEvent.click(screen.getByRole("button", { name: "Ascending order" }));
    expect(lastHref()).toBe("/app");
  });

  it("clearing the box shows everything at once", async () => {
    api.list.mockResolvedValue(page([summary(1)]));
    renderList();
    const box = await screen.findByRole("searchbox", { name: "Search notes" });
    await userEvent.type(box, "foo{Enter}");
    await userEvent.clear(box);
    await waitFor(() =>
      expect(api.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: "" }),
        null,
        expect.anything(),
      ),
    );
  });

  it("Try again after a rejected cursor (422) starts the list over", async () => {
    let first = true;
    api.list.mockImplementation((_p: unknown, cursor: string | null) => {
      if (!cursor) return Promise.resolve(page([summary(1)], first ? "old" : null));
      first = false;
      return Promise.reject(new ApiError({ kind: "validation", status: 422 }));
    });
    renderList();
    await userEvent.click(await screen.findByRole("button", { name: "Load more" }));
    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(api.list).toHaveBeenLastCalledWith(expect.anything(), null, expect.anything()),
    );
    expect(await screen.findByText("Note 1")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
  });

  it("a filter tag that no longer exists is named as deleted", async () => {
    window.history.pushState(null, "", "/app?tag=7a000000-0000-4000-8000-0000000000ff");
    url.search = "tag=7a000000-0000-4000-8000-0000000000ff";
    api.list.mockResolvedValue(page([]));
    renderList();
    expect(await screen.findByText("Tag: deleted tag")).toBeInTheDocument();
  });

  it("the pinned view stops at the first unpinned note", async () => {
    window.history.pushState(null, "", "/app?view=pinned");
    url.search = "view=pinned";
    api.list.mockResolvedValue(page([summary(1, { is_pinned: true }), summary(2)], "c1"));
    renderList();
    expect(await screen.findByText("Note 1")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Pinned notes" })).toBeInTheDocument();
    expect(screen.queryByText("Note 2")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
  });
});
