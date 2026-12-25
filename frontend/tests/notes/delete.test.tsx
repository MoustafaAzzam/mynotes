/**
 * T099 — permanent note deletion dialog (FR-NOTE-07/08; ui-states #15). The full journey (list
 * and direct link afterwards) is in e2e/delete.spec.ts.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DeleteNoteDialog } from "@/components/notes/delete-note-dialog";
import { ApiError } from "@/lib/api/client";

const api = vi.hoisted(() => ({ remove: vi.fn(), get: vi.fn() }));
vi.mock("@/lib/api/notes", () => ({
  notesApi: api,
  noteKeys: {
    all: ["notes"],
    list: () => ["notes", "list"],
    detail: (id: string) => ["notes", "detail", id],
  },
}));
vi.mock("@/lib/api/tags", () => ({ tagKeys: { all: ["tags"] } }));

const NOTE_ID = "00000000-0000-4000-8000-000000000001";

function setup() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  client.setQueryData(["notes", "detail", NOTE_ID], { id: NOTE_ID });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const onDeleted = vi.fn();
  function Harness() {
    const [open, setOpen] = useState(true);
    return (
      <>
        <p>dialog {open ? "open" : "closed"}</p>
        <DeleteNoteDialog
          noteId={NOTE_ID}
          open={open}
          onOpenChange={setOpen}
          onDeleted={onDeleted}
        />
      </>
    );
  }
  const { unmount } = render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>,
  );
  return { client, invalidate, onDeleted, unmount, user: userEvent.setup() };
}

describe("DeleteNoteDialog", () => {
  beforeEach(() => {
    api.remove.mockReset();
    api.get.mockReset();
  });

  it("is a destructive confirmation with Cancel focused by default", async () => {
    setup();
    const dialog = await screen.findByRole("alertdialog", { name: "Delete permanently?" });
    expect(dialog).toHaveTextContent("This can't be undone.");
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus());
  });

  it("Cancel keeps the note", async () => {
    const { user, onDeleted } = setup();
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(screen.getByText("dialog closed")).toBeInTheDocument();
    expect(api.remove).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it("Escape and Enter on the default focus never delete", async () => {
    const { user } = setup();
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus());
    await user.keyboard("{Enter}");
    expect(screen.getByText("dialog closed")).toBeInTheDocument();
    expect(api.remove).not.toHaveBeenCalled();
  });

  it("Delete removes the note, refreshes the list and tags, and retires the cached copy", async () => {
    api.remove.mockResolvedValue(undefined);
    const { user, client, invalidate, onDeleted } = setup();
    await user.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(api.remove).toHaveBeenCalledWith(NOTE_ID);
    // Kept for the screen still watching it (removing it would refetch the deleted note), but
    // marked as old so it is never shown again.
    const cached = client.getQueryState(["notes", "detail", NOTE_ID]);
    expect(cached?.dataUpdatedAt).toBe(0);
    expect(api.get).not.toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["notes", "list"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["tags"] });
  });

  it("the deleted note leaves every cached list page at once (US4 review round 4)", async () => {
    api.remove.mockResolvedValue(undefined);
    const { user, client, onDeleted } = setup();
    const other = "00000000-0000-4000-8000-000000000002";
    const listKey = ["notes", "list", { q: "", sort: "updated_at" }];
    client.setQueryData(listKey, {
      pages: [
        { items: [{ id: other }, { id: NOTE_ID }], next_cursor: "c1" },
        { items: [{ id: NOTE_ID }], next_cursor: null },
      ],
      pageParams: [null, "c1"],
    });
    await user.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    const data = client.getQueryData<{ pages: { items: { id: string }[] }[] }>(listKey);
    expect(data?.pages.map((p) => p.items.map((i) => i.id))).toEqual([[other], []]);
  });

  it("a fetch of the note still on its way can't undo marking the copy as old (round 6)", async () => {
    api.remove.mockResolvedValue(undefined);
    const { user, client, onDeleted } = setup();
    const key = ["notes", "detail", NOTE_ID];
    // The note screen's refetch-on-open, still running when the delete succeeds.
    void client
      .fetchQuery({ queryKey: key, queryFn: () => new Promise(() => {}), staleTime: 0 })
      .catch(() => {});
    await user.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0)); // let any late revert land
    expect(client.getQueryState(key)?.dataUpdatedAt).toBe(0);
    expect(client.getQueryState(key)?.fetchStatus).toBe("idle");
  });

  it("if the page was left while the delete was on its way, it doesn't navigate (round 5)", async () => {
    let finish: () => void = () => {};
    api.remove.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    const { user, onDeleted, invalidate, unmount } = setup();
    await user.click(await screen.findByRole("button", { name: "Delete" }));
    unmount(); // e.g. the browser's Back button: the editor and its dialog are gone
    finish();
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["notes", "list"] }));
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it("once deleted, the dialog's buttons stay disabled while the page leaves", async () => {
    api.remove.mockResolvedValue(undefined);
    const { user, onDeleted } = setup();
    await user.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(api.remove).toHaveBeenCalledTimes(1);
  });

  it("a note that is already gone counts as deleted once the server confirms it", async () => {
    const notFound = () => new ApiError({ kind: "notFound", status: 404, code: "NOT_FOUND" });
    api.remove.mockRejectedValue(notFound());
    api.get.mockRejectedValue(notFound());
    const { user, onDeleted } = setup();
    await user.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("a failure keeps the dialog open with the reason, and Delete can be retried", async () => {
    api.remove
      .mockRejectedValueOnce(new ApiError({ kind: "network", status: 0 }))
      .mockResolvedValueOnce(undefined);
    const { user, onDeleted } = setup();
    await user.click(await screen.findByRole("button", { name: "Delete" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't delete the note. Check your connection, then try again.",
    );
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(onDeleted).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
  });

  it("while the request is on its way, the buttons are disabled and Escape does nothing", async () => {
    let finish: () => void = () => {};
    api.remove.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    const { user, onDeleted } = setup();
    await user.click(await screen.findByRole("button", { name: "Delete" }));
    expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(screen.getByText("dialog open")).toBeInTheDocument();
    finish();
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
  });

  it("a 404 for a note that still exists is an error, not 'deleted' (US4 review round 3)", async () => {
    // e.g. a missing route or a wrong API address answers 404 for the DELETE.
    api.remove.mockRejectedValue(
      new ApiError({ kind: "notFound", status: 404, code: "NOT_FOUND" }),
    );
    api.get.mockResolvedValue({ id: NOTE_ID });
    const { user, onDeleted } = setup();
    await user.click(await screen.findByRole("button", { name: "Delete" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't delete the note.");
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it("a 403 never counts as deleted", async () => {
    api.remove.mockRejectedValue(
      new ApiError({ kind: "notFound", status: 403, code: "NOT_FOUND" }),
    );
    const { user, onDeleted } = setup();
    await user.click(await screen.findByRole("button", { name: "Delete" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(onDeleted).not.toHaveBeenCalled();
    expect(api.get).not.toHaveBeenCalled();
  });
});
