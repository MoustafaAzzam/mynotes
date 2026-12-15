/**
 * T063 — the note editor (data-model "Note editor"; frontend-spec §6; ui-states #4–#10):
 * clean → dirty → saving → saved, undo back to clean, error + Retry, conflict compare with
 * Load latest / Use my version / Copy my text, deleted elsewhere, Save enablement, Ctrl/Cmd+S
 * and blank validation.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { NoteEditor } from "@/components/editor/note-editor";
import { ApiError } from "@/lib/api/client";
import type { Note } from "@/lib/api/notes";

const api = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@/lib/api/notes", () => ({
  notesApi: api,
  noteKeys: {
    all: ["notes"],
    list: () => ["notes", "list"],
    detail: (id: string) => ["notes", "detail", id],
  },
}));
const TAG_WORK = {
  id: "7a000000-0000-4000-8000-000000000001",
  name: "work",
  note_count: 0,
  created_at: "2026-12-01T10:00:00Z",
};
const TAG_HOME = {
  id: "7a000000-0000-4000-8000-000000000002",
  name: "home",
  note_count: 0,
  created_at: "2026-12-01T10:00:00Z",
};
const tagsApiMock = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  rename: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@/lib/api/tags", () => ({ tagsApi: tagsApiMock, tagKeys: { all: ["tags"] } }));
// The attachments module (US5) reaches the real client only when a call is made; these tests
// make none, so the client factory just must not load the app config.
vi.mock("@/lib/api", () => ({ getApiClient: vi.fn() }));
const router = {
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  refresh: vi.fn(),
  prefetch: vi.fn(),
  forward: vi.fn(),
};
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/app" }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const ID = "0d1c2b3a-0000-4000-8000-000000000001";

function doc(...paragraphs: string[]) {
  return {
    type: "doc",
    content: paragraphs.map((p) =>
      p ? { type: "paragraph", content: [{ type: "text", text: p }] } : { type: "paragraph" },
    ),
  };
}

function makeNote(overrides: Partial<Note> = {}): Note {
  return {
    id: ID,
    title: "Groceries",
    snippet: "milk",
    is_pinned: false,
    color: null,
    tags: [],
    attachment_count: 0,
    version: 3,
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-02T10:00:00Z",
    content: doc("milk"),
    attachments: [],
    ...overrides,
  };
}

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function renderEditor(note: Note | null = makeNote()) {
  return render(<NoteEditor note={note} />, { wrapper });
}

const title = () => screen.getByPlaceholderText("Title");
const saveButton = () => screen.getByRole("button", { name: "Save" });
const status = () => screen.getAllByRole("status").find((el) => el.hasAttribute("data-status"))!;

async function contentBox() {
  const box = await screen.findByRole("textbox", { name: "Note content" });
  await waitFor(() => expect(box).toHaveAttribute("contenteditable", "true"));
  return box;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const networkError = () => new ApiError({ kind: "network", status: 0, requestId: "req-1" });

beforeEach(() => {
  vi.clearAllMocks();
  tagsApiMock.list.mockResolvedValue([TAG_HOME, TAG_WORK]);
  window.history.replaceState(null, "", "/app/notes/new");
});

describe("clean, dirty and saved", () => {
  it("starts clean with Save disabled and no badge text", async () => {
    renderEditor();
    await contentBox();
    expect(status()).toHaveAttribute("data-status", "clean");
    expect(status()).toHaveTextContent("");
    expect(saveButton()).toBeDisabled();
  });

  it("editing makes it dirty; undoing back to the baseline makes it clean again", async () => {
    renderEditor();
    await userEvent.type(title(), "!");
    expect(status()).toHaveTextContent("Unsaved changes");
    expect(saveButton()).toBeEnabled();

    await userEvent.type(title(), "{Backspace}");
    expect(status()).toHaveAttribute("data-status", "clean");
    expect(saveButton()).toBeDisabled();
  });

  it("pin and color are draft edits too", async () => {
    renderEditor();
    await userEvent.click(screen.getByRole("button", { name: "Pin note" }));
    expect(status()).toHaveTextContent("Unsaved changes");
    await userEvent.click(screen.getByRole("button", { name: "Pinned" }));
    expect(status()).toHaveAttribute("data-status", "clean");

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Color" }), "teal");
    expect(status()).toHaveTextContent("Unsaved changes");
  });

  it("typing in the content makes it dirty", async () => {
    renderEditor();
    const box = await contentBox();
    await userEvent.click(box);
    await userEvent.keyboard(" and eggs");
    await waitFor(() => expect(status()).toHaveTextContent("Unsaved changes"));
  });

  it("Save: saving (busy, disabled, still editable) → saved; next edit → dirty", async () => {
    const pending = deferred<Note>();
    api.save.mockReturnValue(pending.promise);
    renderEditor();
    await userEvent.clear(title());
    await userEvent.type(title(), "Shopping");
    await userEvent.click(saveButton());

    expect(api.save).toHaveBeenCalledWith(ID, 3, {
      title: "Shopping",
      content: doc("milk"),
      is_pinned: false,
      color: null,
      tag_ids: [],
      attachment_ids: [],
    });
    expect(status()).toHaveTextContent("Saving…");
    expect(saveButton()).toBeDisabled();
    expect(saveButton()).toHaveAttribute("aria-busy", "true");
    expect(title()).toBeEnabled();

    pending.resolve(
      makeNote({ title: "Shopping", version: 4, updated_at: "2026-12-04T10:00:00Z" }),
    );
    await waitFor(() => expect(status()).toHaveTextContent("Saved · just now"));
    expect(saveButton()).toBeDisabled();

    await userEvent.type(title(), "!");
    expect(status()).toHaveTextContent("Unsaved changes");
    await userEvent.click(saveButton());
    expect(api.save).toHaveBeenLastCalledWith(
      ID,
      4,
      expect.objectContaining({ title: "Shopping!" }),
    );
  });

  it("an edit made while saving stays unsaved after the save succeeds", async () => {
    const pending = deferred<Note>();
    api.save.mockReturnValue(pending.promise);
    renderEditor();
    await userEvent.type(title(), " A");
    await userEvent.click(saveButton());
    await userEvent.type(title(), "B");
    pending.resolve(makeNote({ title: "Groceries A", version: 4 }));
    await waitFor(() => expect(status()).toHaveTextContent("Unsaved changes"));
    expect(title()).toHaveValue("Groceries AB");
  });

  it("Ctrl+S and Cmd+S save; nothing happens when there is nothing to save", async () => {
    api.save.mockResolvedValue(makeNote({ title: "Groceries 2", version: 4 }));
    renderEditor();
    await userEvent.keyboard("{Control>}s{/Control}");
    expect(api.save).not.toHaveBeenCalled();

    await userEvent.type(title(), " 2");
    await userEvent.keyboard("{Meta>}s{/Meta}");
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
  });

  it("a double Save sends one request", async () => {
    const pending = deferred<Note>();
    api.save.mockReturnValue(pending.promise);
    renderEditor();
    await userEvent.type(title(), "!");
    await userEvent.keyboard("{Control>}s{/Control}{Control>}s{/Control}");
    expect(api.save).toHaveBeenCalledTimes(1);
    pending.resolve(makeNote({ title: "Groceries!", version: 4 }));
    await waitFor(() => expect(status()).toHaveAttribute("data-status", "saved"));
  });
});

describe("new note", () => {
  it("creates on the first Save and gives the page the note's address", async () => {
    api.create.mockResolvedValue(makeNote({ title: "First", version: 1 }));
    renderEditor(null);
    await userEvent.type(title(), "First");
    const box = await contentBox();
    await userEvent.click(box);
    await userEvent.keyboard("milk");
    await waitFor(() => expect(saveButton()).toBeEnabled());
    await userEvent.click(saveButton());

    expect(api.create).toHaveBeenCalledWith(
      expect.objectContaining({ title: "First", content: doc("milk") }),
    );
    await waitFor(() => expect(status()).toHaveTextContent("Saved"));
    await waitFor(() => expect(window.location.pathname).toBe(`/app/notes/${ID}`));
  });

  it("stays on the new-note page, guarded, while typing continued during the first save", async () => {
    let resolve!: (n: ReturnType<typeof makeNote>) => void;
    api.create.mockReturnValue(new Promise((r) => (resolve = r)));
    renderEditor(null);
    await userEvent.type(title(), "First");
    const box = await contentBox();
    await userEvent.click(box);
    await userEvent.keyboard("milk");
    await waitFor(() => expect(saveButton()).toBeEnabled());
    await userEvent.click(saveButton());
    await userEvent.click(box);
    await userEvent.keyboard(" more");
    resolve(makeNote({ title: "First", version: 1 }));

    await waitFor(() => expect(status()).toHaveTextContent("Unsaved changes"));
    expect(window.location.pathname).not.toBe(`/app/notes/${ID}`);
    api.save.mockImplementation((_id: string, _v: number, body: { content: Note["content"] }) =>
      Promise.resolve(makeNote({ title: "First", version: 2, content: body.content })),
    );
    await userEvent.click(saveButton());
    await waitFor(() => expect(window.location.pathname).toBe(`/app/notes/${ID}`));
  });
});

describe("validation", () => {
  it("blocks a blank title and blank content with field messages", async () => {
    renderEditor(null);
    await userEvent.type(title(), "   ");
    expect(screen.getByText("Title is required")).toBeInTheDocument();
    expect(screen.getByText("Content is required")).toBeInTheDocument();
    expect(title()).toHaveAttribute("aria-invalid", "true");
    expect(title()).toHaveAccessibleDescription("Title is required");
    const box = await contentBox();
    await waitFor(() => expect(box).toHaveAttribute("aria-invalid", "true"));
    expect(saveButton()).toBeDisabled();
    await userEvent.keyboard("{Control>}s{/Control}");
    expect(api.create).not.toHaveBeenCalled();
  });

  it("shows the server's 422 field messages", async () => {
    api.save.mockRejectedValue(
      new ApiError({
        kind: "validation",
        status: 422,
        code: "VALIDATION_ERROR",
        details: {
          fields: [
            { field: "content", message: "The document contains content that is not allowed." },
          ],
        },
      }),
    );
    renderEditor();
    await userEvent.type(title(), "!");
    await userEvent.click(saveButton());
    expect(
      await screen.findByText("The document contains content that is not allowed."),
    ).toBeInTheDocument();
    expect(status()).toHaveTextContent("Unsaved changes");
  });

  it("explains a note that is too large", async () => {
    api.save.mockRejectedValue(
      new ApiError({ kind: "validation", status: 413, code: "PAYLOAD_TOO_LARGE" }),
    );
    renderEditor();
    await userEvent.type(title(), "!");
    await userEvent.click(saveButton());
    expect(await screen.findByText(/too large to save/)).toBeInTheDocument();
  });
});

describe("failed save", () => {
  it("keeps the draft, says why, and Retry saves", async () => {
    api.save
      .mockRejectedValueOnce(networkError())
      .mockResolvedValueOnce(makeNote({ title: "Groceries!", version: 4 }));
    renderEditor();
    await userEvent.type(title(), "!");
    await userEvent.click(saveButton());

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't save your note.");
    expect(alert).toHaveTextContent("Check your connection");
    expect(alert).toHaveTextContent("req-1");
    expect(status()).toHaveTextContent("Couldn't save");
    expect(title()).toHaveValue("Groceries!");

    await userEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(status()).toHaveTextContent("Saved"));
    expect(screen.queryByText("Couldn't save your note.")).not.toBeInTheDocument();
  });

  it("an expired session returns to dirty without an error (the sign-in dialog takes over)", async () => {
    api.save.mockRejectedValue(new ApiError({ kind: "sessionExpired", status: 401 }));
    renderEditor();
    await userEvent.type(title(), "!");
    await userEvent.click(saveButton());
    await waitFor(() => expect(status()).toHaveTextContent("Unsaved changes"));
    expect(screen.queryByText("Couldn't save your note.")).not.toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
  });
});

describe("conflict", () => {
  const latest = () =>
    makeNote({
      title: "Groceries (phone)",
      version: 5,
      content: doc("bread"),
      is_pinned: true,
      updated_at: "2026-12-04T09:00:00Z",
    });

  async function reachConflict() {
    api.save.mockRejectedValueOnce(
      new ApiError({
        kind: "conflict",
        status: 409,
        code: "NOTE_VERSION_CONFLICT",
        details: { current_version: 5 },
      }),
    );
    api.get.mockResolvedValue(latest());
    renderEditor();
    await userEvent.clear(title());
    await userEvent.type(title(), "Groceries (laptop)");
    await userEvent.click(saveButton());
    return screen.findByRole("alertdialog", { name: "This note was changed somewhere else" });
  }

  it("shows a labelled side-by-side compare", async () => {
    const dialog = await reachConflict();
    expect(api.get).toHaveBeenCalledWith(ID);
    const server = within(dialog).getByRole("region", { name: "Latest saved version" });
    const mine = within(dialog).getByRole("region", { name: "Your version" });
    expect(server).toHaveTextContent("Groceries (phone)");
    expect(server).toHaveTextContent("bread");
    expect(server).toHaveTextContent("PinnedYes");
    expect(mine).toHaveTextContent("Groceries (laptop)");
    expect(mine).toHaveTextContent("milk");
    expect(status()).toHaveTextContent("Changed elsewhere");
  });

  it("Use my version rebases onto the latest version; the overwrite needs another Save", async () => {
    await reachConflict();
    await userEvent.click(screen.getByRole("button", { name: "Use my version" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(status()).toHaveTextContent("Unsaved changes");
    expect(api.save).toHaveBeenCalledTimes(1);

    api.save.mockResolvedValue(makeNote({ title: "Groceries (laptop)", version: 6 }));
    await userEvent.click(saveButton());
    expect(api.save).toHaveBeenLastCalledWith(
      ID,
      5,
      expect.objectContaining({ title: "Groceries (laptop)" }),
    );
  });

  it("Load latest asks first, then replaces the draft", async () => {
    await reachConflict();
    await userEvent.click(screen.getByRole("button", { name: "Load latest" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Load latest" }));
    await userEvent.click(screen.getByRole("button", { name: "Discard and load latest" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(title()).toHaveValue("Groceries (phone)");
    expect(await screen.findByText("bread")).toBeInTheDocument();
    expect(status()).toHaveAttribute("data-status", "clean");
    expect(screen.getByRole("button", { name: "Pinned" })).toHaveAttribute("aria-pressed", "true");
  });

  it("Copy my text copies the draft and stays in the conflict", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await reachConflict();
    await userEvent.click(screen.getByRole("button", { name: "Copy my text" }));
    expect(writeText).toHaveBeenCalledWith("Groceries (laptop)\n\nmilk");
    expect(toast.success).toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });

  it("Save stays disabled while the conflict is open", async () => {
    await reachConflict();
    // The modal hides the page from assistive tech (no accessible name), so find it by text.
    expect(screen.getByText("Save", { selector: "button" })).toBeDisabled();
  });
});

describe("deleted elsewhere", () => {
  it("offers Copy my text and Close (back to the list, without asking)", async () => {
    api.save.mockRejectedValue(new ApiError({ kind: "notFound", status: 404, code: "NOT_FOUND" }));
    renderEditor();
    await userEvent.type(title(), "!");
    await userEvent.click(saveButton());
    const dialog = await screen.findByRole("alertdialog", { name: "This note no longer exists." });
    expect(within(dialog).getByRole("button", { name: "Copy my text" })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/app"));
    expect(
      screen.queryByRole("alertdialog", { name: "Discard unsaved changes?" }),
    ).not.toBeInTheDocument();
  });

  it("a conflict whose reload finds the note gone also says it no longer exists", async () => {
    api.save.mockRejectedValue(new ApiError({ kind: "conflict", status: 409 }));
    api.get.mockRejectedValue(new ApiError({ kind: "notFound", status: 404 }));
    renderEditor();
    await userEvent.type(title(), "!");
    await userEvent.click(saveButton());
    expect(
      await screen.findByRole("alertdialog", { name: "This note no longer exists." }),
    ).toBeInTheDocument();
  });
});

describe("tags (US3)", () => {
  it("choosing and removing tags edits the draft and is saved only with Save", async () => {
    api.save.mockImplementation((_id: string, _v: number, body: { tag_ids: string[] }) =>
      Promise.resolve(
        makeNote({
          version: 4,
          tags: body.tag_ids.map((id) => (id === TAG_WORK.id ? TAG_WORK : TAG_HOME)),
        }),
      ),
    );
    renderEditor(makeNote());
    await contentBox();
    // "saved" when an earlier test saved this note id moments ago (recent-saves hand-off).
    await waitFor(() => expect(status().getAttribute("data-status")).toMatch(/^(clean|saved)$/));

    await userEvent.click(screen.getByRole("button", { name: "Tags" }));
    await userEvent.click(await screen.findByRole("button", { name: "work" }));
    expect(status()).toHaveTextContent("Unsaved changes");
    expect(api.save).not.toHaveBeenCalled();
    expect(
      within(screen.getByRole("list", { name: "Note tags" })).getByText("work"),
    ).toBeInTheDocument();

    // Removing it again returns to the baseline: clean.
    await userEvent.keyboard("{Escape}"); // close the picker
    await userEvent.click(screen.getByRole("button", { name: "Remove tag work" }));
    // "saved" when an earlier test saved this note id moments ago (recent-saves hand-off).
    await waitFor(() => expect(status().getAttribute("data-status")).toMatch(/^(clean|saved)$/));

    // Clicking the chip outside closed the picker; open it again.
    await userEvent.click(screen.getByRole("button", { name: "Tags" }));
    await userEvent.click(await screen.findByRole("button", { name: "home" }));
    await userEvent.keyboard("{Escape}");
    await userEvent.click(saveButton());
    await waitFor(() => expect(api.save).toHaveBeenCalledTimes(1));
    expect(api.save.mock.calls[0]?.[2]).toMatchObject({ tag_ids: [TAG_HOME.id] });
    await waitFor(() => expect(status()).toHaveTextContent("Saved"));
  });

  it("creating a tag from the picker is immediate and adds it to the draft", async () => {
    const created = { ...TAG_WORK, id: "7a000000-0000-4000-8000-000000000003", name: "Ideas" };
    tagsApiMock.create.mockResolvedValue(created);
    renderEditor(makeNote());
    await userEvent.click(screen.getByRole("button", { name: "Tags" }));
    await userEvent.type(await screen.findByLabelText("Find or create a tag"), "Ideas");
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(tagsApiMock.create).toHaveBeenCalledWith("Ideas"));
    expect(toast.success).toHaveBeenCalledWith("Tag “Ideas” created");
    expect(status()).toHaveTextContent("Unsaved changes");
    expect(api.save).not.toHaveBeenCalled();
  });
  it("a tag created in the picker isn't shown as deleted before the list reloads", async () => {
    const created = { ...TAG_WORK, id: "7a000000-0000-4000-8000-000000000004", name: "Fresh" };
    tagsApiMock.create.mockImplementation(() => {
      tagsApiMock.list.mockReturnValue(new Promise(() => undefined)); // the reload never lands
      return Promise.resolve(created);
    });
    renderEditor(makeNote());
    await userEvent.click(screen.getByRole("button", { name: "Tags" }));
    await userEvent.type(await screen.findByLabelText("Find or create a tag"), "Fresh");
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(await screen.findByRole("button", { name: "Remove tag Fresh" })).toBeInTheDocument();
  });

  it("a tag deleted elsewhere is marked, and its 404 is not 'note deleted' (US3 review)", async () => {
    const gone = { id: "7a000000-0000-4000-8000-0000000000ff", name: "old" };
    api.save.mockRejectedValue(
      new ApiError({
        kind: "notFound",
        status: 404,
        code: "NOT_FOUND",
        details: { field: "tag_ids" },
      }),
    );
    renderEditor(makeNote({ tags: [gone] }));
    expect(
      await screen.findByRole("button", { name: "Remove tag old (deleted)" }),
    ).toBeInTheDocument();
    await userEvent.type(title(), "!");
    await userEvent.click(saveButton());
    expect(await screen.findByText(/A tag on this note was deleted/)).toBeInTheDocument();
    // The tag list is reloaded so the picker can mark which tag is gone.
    await waitFor(() => expect(tagsApiMock.list.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(
      screen.queryByRole("alertdialog", { name: "This note no longer exists." }),
    ).not.toBeInTheDocument();
  });

  it("the picker matches names like the server and won't create past 50 tags", async () => {
    const multi = { ...TAG_WORK, id: "7a000000-0000-4000-8000-000000000009", name: "Work Items" };
    tagsApiMock.list.mockResolvedValue([TAG_HOME, TAG_WORK, multi]);
    const { unmount } = renderEditor(makeNote());
    await userEvent.click(screen.getByRole("button", { name: "Tags" }));
    const box = await screen.findByLabelText("Find or create a tag");
    // "work   items" is the same name to the server: no Create, so no 409.
    await userEvent.type(box, "work   items");
    expect(screen.queryByRole("button", { name: "Create" })).not.toBeInTheDocument();
    await userEvent.clear(box);
    await userEvent.type(box, "new one");
    expect(screen.getByRole("button", { name: "Create" })).toBeInTheDocument();
    unmount();

    // A note with 50 tags can't take another: Create would make a tag it can't attach.
    const fifty = Array.from({ length: 50 }, (_, i) => ({
      id: `7a000000-0000-4000-8000-${String(100 + i).padStart(12, "0")}`,
      name: `t${i}`,
    }));
    tagsApiMock.list.mockResolvedValue(fifty.map((t) => ({ ...TAG_WORK, ...t })));
    renderEditor(makeNote({ tags: fifty }));
    await userEvent.click(screen.getByRole("button", { name: "Tags" }));
    await userEvent.type(await screen.findByLabelText("Find or create a tag"), "another");
    expect(screen.queryByRole("button", { name: "Create" })).not.toBeInTheDocument();
    expect(screen.getByText("A note can have at most 50 tags.")).toBeInTheDocument();
  });
});

describe("delete (US4)", () => {
  async function openDelete() {
    await userEvent.click(screen.getByRole("button", { name: "More actions" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Delete note" }));
    return screen.findByRole("alertdialog", { name: "Delete permanently?" });
  }

  it("a new note has no delete action until it is saved", async () => {
    renderEditor(null);
    await contentBox();
    expect(screen.queryByRole("button", { name: "More actions" })).not.toBeInTheDocument();
  });

  it("with unsaved edits, deleting leaves for the list without asking to discard", async () => {
    api.remove.mockResolvedValue(undefined);
    renderEditor();
    await userEvent.type(title(), "!");
    const dialog = await openDelete();
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/app"));
    expect(router.push).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog", { name: /discard/i })).not.toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith("Note deleted.");
  });

  it("Ctrl+S does not save while the delete dialog is open", async () => {
    renderEditor();
    await userEvent.type(title(), "!");
    await openDelete();
    await userEvent.keyboard("{Control>}s{/Control}");
    expect(api.save).not.toHaveBeenCalled();
  });

  it("closing the dialog returns focus to the More actions button", async () => {
    renderEditor();
    await contentBox();
    const dialog = await openDelete();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "More actions" })).toHaveFocus());
  });
});
