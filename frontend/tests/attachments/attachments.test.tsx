/**
 * T112 — attachments in the note editor (FR-ATTACH-01, -04..-06; ui-states #12–#14; research
 * R21): upload progress / failed / complete chips, client pre-checks, Cancel, Retry, Remove
 * (discarding only never-saved files), inline image and file nodes, Download, and a retried
 * note Save that re-sends the same staged ids without uploading again.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { NoteEditor } from "@/components/editor/note-editor";
import type { Attachment } from "@/lib/api/attachments";
import { ApiError } from "@/lib/api/client";
import type { Note } from "@/lib/api/notes";

const notes = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@/lib/api/notes", () => ({
  notesApi: notes,
  noteKeys: {
    all: ["notes"],
    list: () => ["notes", "list"],
    detail: (id: string) => ["notes", "detail", id],
  },
}));
const files = vi.hoisted(() => ({ upload: vi.fn(), discard: vi.fn(), url: vi.fn() }));
vi.mock("@/lib/api/attachments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/attachments")>()),
  attachmentsApi: files,
}));
vi.mock("@/lib/api", () => ({ getApiClient: vi.fn() }));
vi.mock("@/lib/api/tags", () => ({
  tagsApi: { list: vi.fn().mockResolvedValue([]) },
  tagKeys: { all: ["tags"] },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/app",
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const NOTE_ID = "0d1c2b3a-0000-4000-8000-000000000001";
const PNG_ID = "a1000000-0000-4000-8000-000000000001";
const PDF_ID = "a1000000-0000-4000-8000-000000000002";
const MB = 1024 * 1024;

function attachment(overrides: Partial<Attachment> = {}): Attachment {
  return {
    id: PNG_ID,
    original_filename: "photo.png",
    content_type: "image/png",
    size_bytes: 2048,
    status: "staged",
    is_image: true,
    created_at: "2026-12-07T10:00:00Z",
    ...overrides,
  };
}

const PDF = attachment({
  id: PDF_ID,
  original_filename: "تقرير.pdf",
  content_type: "application/pdf",
  size_bytes: 3 * MB,
  is_image: false,
});

function paragraph(text: string) {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

function makeNote(overrides: Partial<Note> = {}): Note {
  return {
    id: NOTE_ID,
    title: "Trip",
    snippet: "plan",
    is_pinned: false,
    color: null,
    tags: [],
    attachment_count: 0,
    version: 3,
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-02T10:00:00Z",
    content: { type: "doc", content: [paragraph("plan")] },
    attachments: [],
    ...overrides,
  };
}

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

async function renderEditor(note: Note | null = makeNote()) {
  const view = render(<NoteEditor note={note} />, { wrapper });
  const box = await screen.findByRole("textbox", { name: "Note content" });
  await waitFor(() => expect(box).toHaveAttribute("contenteditable", "true"));
  return { ...view, box };
}

function file(name: string, size = 1024, type = "") {
  const f = new File(["x"], name, { type });
  Object.defineProperty(f, "size", { value: size });
  return f;
}

async function pick(...chosen: File[]) {
  await userEvent.upload(screen.getByTestId("attachment-input"), chosen, { applyAccept: false });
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

const list = () => screen.getByRole("list", { name: "Attachments" });
const saveButton = () => screen.getByRole("button", { name: "Save" });

beforeEach(() => {
  vi.clearAllMocks();
  files.url.mockResolvedValue({ url: "https://storage.test/signed", expires_at: "" });
  files.discard.mockResolvedValue(undefined);
});

describe("upload states", () => {
  it("shows progress, then a Pending-save chip and an inline image", async () => {
    const upload = deferred<Attachment>();
    let report: (fraction: number) => void = () => undefined;
    files.upload.mockImplementation((_f: File, opts: { onProgress: (n: number) => void }) => {
      report = opts.onProgress;
      return upload.promise;
    });
    const { box } = await renderEditor();
    await pick(file("photo.png", 2048, "image/png"));

    const bar = screen.getByRole("progressbar", { name: "Uploading photo.png" });
    expect(bar).toHaveAttribute("aria-valuenow", "0");
    act(() => report(0.4));
    expect(bar).toHaveAttribute("aria-valuenow", "40");

    await act(async () => upload.resolve(attachment()));
    const chip = within(list()).getByText("photo.png").closest("li")!;
    expect(within(chip).getByText("Pending save")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();

    // The image node shows the picture through a signed URL fetched on demand.
    const img = await within(box).findByRole("img", { name: "photo.png" });
    expect(img).toHaveAttribute("src", "https://storage.test/signed");
    expect(files.url).toHaveBeenCalledWith(PNG_ID, "inline", expect.anything());
    expect(saveButton()).toBeEnabled();
  });

  it("refuses too-large and unsupported files before uploading", async () => {
    await renderEditor();
    await pick(file("big.pdf", 11 * MB), file("tool.exe"), file("logo.svg"));
    const alerts = within(list()).getAllByRole("alert");
    expect(alerts.map((a) => a.textContent)).toEqual([
      "Larger than 10 MB",
      "File type not allowed",
      "File type not allowed",
    ]);
    expect(files.upload).not.toHaveBeenCalled();
    expect(within(list()).queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });

  it("explains a server refusal (415) without offering Retry", async () => {
    files.upload.mockRejectedValue(
      new ApiError({ kind: "validation", status: 415, code: "UNSUPPORTED_MEDIA_TYPE" }),
    );
    await renderEditor();
    await pick(file("cat.png"));
    expect(await within(list()).findByRole("alert")).toHaveTextContent("File type not allowed");
    expect(within(list()).queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });

  it("offers Retry after a network failure and uploads the same file again", async () => {
    files.upload
      .mockRejectedValueOnce(new ApiError({ kind: "network", status: 0 }))
      .mockResolvedValueOnce(attachment());
    await renderEditor();
    const chosen = file("photo.png");
    await pick(chosen);
    expect(await within(list()).findByRole("alert")).toHaveTextContent(
      "Upload failed. Check your connection.",
    );
    await userEvent.click(within(list()).getByRole("button", { name: "Retry" }));
    expect(await within(list()).findByText("Pending save")).toBeInTheDocument();
    expect(files.upload).toHaveBeenCalledTimes(2);
    expect(files.upload.mock.calls[1]![0]).toBe(chosen);
  });

  it("Cancel stops an upload in progress", async () => {
    let signal: AbortSignal | undefined;
    files.upload.mockImplementation((_f: File, opts: { signal: AbortSignal }) => {
      signal = opts.signal;
      return new Promise((_res, rej) =>
        opts.signal.addEventListener("abort", () =>
          rej(new ApiError({ kind: "aborted", status: 0 })),
        ),
      );
    });
    await renderEditor();
    await pick(file("photo.png"));
    await userEvent.click(within(list()).getByRole("button", { name: "Cancel" }));
    expect(signal?.aborted).toBe(true);
    expect(screen.queryByRole("list", { name: "Attachments" })).not.toBeInTheDocument();
  });

  it("keeps Arabic names as they are", async () => {
    files.upload.mockResolvedValue(PDF);
    const { box } = await renderEditor();
    await pick(file("تقرير.pdf"));
    expect(await within(list()).findByText("تقرير.pdf")).toHaveAttribute("dir", "auto");
    // The inline file card names the file too.
    expect(within(box).getByText("تقرير.pdf")).toBeInTheDocument();
  });
});

describe("remove and save", () => {
  it("Remove discards a never-saved upload and takes it out of the body", async () => {
    files.upload.mockResolvedValue(attachment());
    const { box } = await renderEditor();
    await pick(file("photo.png"));
    await within(box).findByRole("img", { name: "photo.png" });

    await userEvent.click(within(list()).getByRole("button", { name: "Remove photo.png" }));
    expect(files.discard).toHaveBeenCalledWith(PNG_ID);
    expect(within(box).queryByRole("img")).not.toBeInTheDocument();
    expect(box.querySelector("[data-attachment-id]")).toBeNull();
    expect(screen.queryByRole("list", { name: "Attachments" })).not.toBeInTheDocument();
    // Back to the saved state: nothing to save.
    expect(saveButton()).toBeDisabled();
  });

  it("removing a saved file only leaves the draft; the next Save drops it", async () => {
    const saved = { ...PDF, status: "attached" as const };
    notes.save.mockImplementation(async (_id: string, _v: number, body: unknown) =>
      makeNote({ version: 4, attachments: [], ...(body as object) }),
    );
    await renderEditor(makeNote({ attachments: [saved], attachment_count: 1 }));
    const chip = within(list()).getByText("تقرير.pdf").closest("li")!;
    expect(within(chip).queryByText("Pending save")).not.toBeInTheDocument();

    await userEvent.click(within(chip).getByRole("button", { name: "Remove تقرير.pdf" }));
    expect(files.discard).not.toHaveBeenCalled();
    await userEvent.click(saveButton());
    await waitFor(() => expect(notes.save).toHaveBeenCalled());
    expect(notes.save.mock.calls[0]![2]).toMatchObject({ attachment_ids: [] });
  });

  it("a failed Save is retried with the same staged ids and no new upload", async () => {
    files.upload.mockResolvedValue(attachment());
    notes.save
      .mockRejectedValueOnce(new ApiError({ kind: "network", status: 0 }))
      .mockResolvedValueOnce(
        makeNote({ version: 4, attachments: [attachment({ status: "attached" })] }),
      );
    await renderEditor();
    await pick(file("photo.png"));
    await within(list()).findByText("Pending save");

    await userEvent.click(saveButton());
    const alert = await screen.findByText("Couldn't save your note.");
    await userEvent.click(
      within(alert.closest("[role=alert]") as HTMLElement).getByRole("button", { name: "Retry" }),
    );

    await waitFor(() => expect(notes.save).toHaveBeenCalledTimes(2));
    expect(notes.save.mock.calls[0]![2]).toMatchObject({ attachment_ids: [PNG_ID] });
    expect(notes.save.mock.calls[1]![2]).toMatchObject({ attachment_ids: [PNG_ID] });
    expect(files.upload).toHaveBeenCalledTimes(1);
    // Saved: no longer pending.
    await waitFor(() => expect(within(list()).queryByText("Pending save")).not.toBeInTheDocument());
  });

  it("a file no longer available is a fixable save error, not a deleted note", async () => {
    files.upload.mockResolvedValue(attachment());
    notes.save.mockRejectedValue(
      new ApiError({
        kind: "notFound",
        status: 404,
        code: "NOT_FOUND",
        details: { field: "attachment_ids" },
      }),
    );
    await renderEditor();
    await pick(file("photo.png"));
    await within(list()).findByText("Pending save");
    await userEvent.click(saveButton());
    expect(
      await screen.findByText(
        "A file on this note is no longer available. Remove it, then save again.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/deleted/i)).not.toBeInTheDocument();
  });
});

describe("download", () => {
  it("Download saves the file under its name without leaving the page", async () => {
    // US5 review: no same-tab navigation, so no "Leave site?" prompt with unsaved changes.
    const saved: Array<{ href: string; download: string }> = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved.push({ href: this.href, download: this.download });
    });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(new Blob(["%PDF"]), { status: 200 }));
    const createUrl = vi.fn(() => "blob:local-copy");
    Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: vi.fn() });

    await renderEditor(makeNote({ attachments: [{ ...PDF, status: "attached" }] }));
    await userEvent.click(within(list()).getByRole("button", { name: "Download تقرير.pdf" }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(files.url).toHaveBeenCalledWith(PDF_ID, "attachment");
    expect(fetchMock).toHaveBeenCalledWith("https://storage.test/signed", expect.anything());
    expect(saved[0]).toEqual({ href: "blob:local-copy", download: "تقرير.pdf" });
    click.mockRestore();
    fetchMock.mockRestore();
  });

  it("an unavailable image says so instead of breaking the note", async () => {
    files.url.mockRejectedValue(new ApiError({ kind: "notFound", status: 404 }));
    const note = makeNote({
      attachments: [attachment({ status: "attached" })],
      content: {
        type: "doc",
        content: [paragraph("plan"), { type: "image", attrs: { attachmentId: PNG_ID, alt: "" } }],
      },
    });
    const { box } = await renderEditor(note);
    expect(await within(box).findByText("· Image not available")).toBeInTheDocument();
  });
});

describe("review fixes (US5)", () => {
  it("Retry respects the 20-file limit when the note filled up meanwhile", async () => {
    const nineteen = Array.from({ length: 19 }, (_, i) =>
      attachment({
        id: `c0000000-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`,
        original_filename: `f${i}.png`,
        status: "attached",
      }),
    );
    files.upload
      .mockRejectedValueOnce(new ApiError({ kind: "network", status: 0 }))
      .mockResolvedValueOnce(attachment());
    await renderEditor(makeNote({ attachments: nineteen, attachment_count: 19 }));
    await pick(file("late.png"));
    await within(list()).findByRole("button", { name: "Retry" });
    await pick(file("photo.png")); // the 20th
    await within(list()).findByText("Pending save");

    await userEvent.click(within(list()).getByRole("button", { name: "Retry" }));
    expect(await within(list()).findByText("A note can have at most 20 files")).toBeInTheDocument();
    expect(files.upload).toHaveBeenCalledTimes(2);

    // Round 2: Retry stays offered, and works once a file is removed.
    files.upload.mockResolvedValueOnce(attachment({ id: PDF_ID, original_filename: "late.png" }));
    await userEvent.click(within(list()).getByRole("button", { name: "Remove f0.png" }));
    await userEvent.click(within(list()).getByRole("button", { name: "Retry" }));
    expect(await within(list()).findByText("late.png")).toBeInTheDocument();
    expect(files.upload).toHaveBeenCalledTimes(3);
  });

  it("an upload cancelled as it finishes is discarded, not added", async () => {
    const done = deferred<Attachment>();
    files.upload.mockReturnValue(done.promise); // finishes even though Cancel was pressed
    const { box } = await renderEditor();
    await pick(file("photo.png"));
    await userEvent.click(within(list()).getByRole("button", { name: "Cancel" }));
    await act(async () => done.resolve(attachment()));
    await waitFor(() => expect(files.discard).toHaveBeenCalledWith(PNG_ID));
    expect(screen.queryByRole("list", { name: "Attachments" })).not.toBeInTheDocument();
    expect(box.querySelector("[data-attachment-id]")).toBeNull();
    expect(saveButton()).toBeDisabled();
  });

  it("a deleted account gets no Retry", async () => {
    files.upload.mockRejectedValue(
      new ApiError({ kind: "accountDeleted", status: 401, code: "ACCOUNT_DELETED" }),
    );
    await renderEditor();
    await pick(file("photo.png"));
    expect(await within(list()).findByRole("alert")).toHaveTextContent(
      "This account is being deleted.",
    );
    expect(within(list()).queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });

  it("leaving while a file uploads asks first", async () => {
    files.upload.mockReturnValue(new Promise(() => undefined));
    await renderEditor();
    await pick(file("photo.png"));
    await userEvent.click(screen.getByRole("link", { name: "All notes" }));
    expect(
      await screen.findByRole("alertdialog", { name: /discard unsaved changes/i }),
    ).toBeInTheDocument();
  });

  it("Remove during a Save does not discard the file that Save is sending", async () => {
    files.upload.mockResolvedValue(attachment());
    const saving = deferred<Note>();
    notes.save.mockReturnValue(saving.promise);
    await renderEditor();
    await pick(file("photo.png"));
    await within(list()).findByText("Pending save");
    await userEvent.click(saveButton());
    await userEvent.click(within(list()).getByRole("button", { name: "Remove photo.png" }));
    expect(files.discard).not.toHaveBeenCalled();
    await act(async () => saving.resolve(makeNote({ version: 4 })));
  });

  it("marks exactly the files a Save reported as unavailable", async () => {
    files.upload
      .mockResolvedValueOnce(attachment())
      .mockResolvedValueOnce({ ...PDF, status: "staged" });
    notes.save.mockRejectedValue(
      new ApiError({
        kind: "notFound",
        status: 404,
        code: "NOT_FOUND",
        details: { field: "attachment_ids", missing_ids: [PDF_ID] },
      }),
    );
    await renderEditor();
    await pick(file("photo.png"));
    await pick(file("تقرير.pdf"));
    await waitFor(() => expect(within(list()).getAllByText("Pending save")).toHaveLength(2));
    await userEvent.click(saveButton());
    const gone = (await within(list()).findByText("No longer available")).closest("li")!;
    expect(within(gone).getByText("تقرير.pdf")).toBeInTheDocument();
    const fine = within(list()).getByText("photo.png").closest("li")!;
    expect(within(fine).queryByText("No longer available")).not.toBeInTheDocument();
  });
});

describe("review fixes, round 2 (US5)", () => {
  it("a new note keeps its Back guard while a file is still uploading after Save", async () => {
    window.history.replaceState(null, "", "/app/notes/new");
    const upload = deferred<Attachment>();
    files.upload.mockReturnValue(upload.promise);
    notes.create.mockResolvedValue(makeNote());
    await renderEditor(null);
    await userEvent.type(screen.getByPlaceholderText("Title"), "Trip");
    await userEvent.click(screen.getByRole("textbox", { name: "Note content" }));
    await userEvent.keyboard("plan");
    await pick(file("photo.png"));
    await userEvent.click(saveButton());
    await waitFor(() => expect(notes.create).toHaveBeenCalled());
    // Saved, but the upload is still running: the page keeps its guarded "new" address.
    await new Promise((r) => setTimeout(r, 50));
    expect(window.location.pathname).toBe("/app/notes/new");
    await act(async () => upload.resolve(attachment()));
  });

  it("a file removed during a Save that fails is discarded afterwards", async () => {
    files.upload.mockResolvedValue(attachment());
    const saving = deferred<Note>();
    notes.save.mockReturnValue(saving.promise);
    await renderEditor();
    await pick(file("photo.png"));
    await within(list()).findByText("Pending save");
    await userEvent.click(saveButton());
    await userEvent.click(within(list()).getByRole("button", { name: "Remove photo.png" }));
    expect(files.discard).not.toHaveBeenCalled();
    await act(async () => saving.reject(new ApiError({ kind: "network", status: 0 })));
    await waitFor(() => expect(files.discard).toHaveBeenCalledWith(PNG_ID));
  });

  it("a file gone from Storage is reported as no longer available", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(JSON.stringify({ statusCode: "404", code: "NoSuchKey" }), { status: 400 }),
      );
    await renderEditor(makeNote({ attachments: [{ ...PDF, status: "attached" }] }));
    await userEvent.click(within(list()).getByRole("button", { name: "Download تقرير.pdf" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("This file is no longer available."),
    );
    fetchMock.mockRestore();
  });

  it("without its details, a file still downloads with an extension", async () => {
    const saved: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved.push(this.download);
    });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(new Blob(["%PDF"]), {
        status: 200,
        headers: { "content-type": "application/pdf" }, // as Storage sends it
      }),
    );
    Object.assign(URL, { createObjectURL: vi.fn(() => "blob:x"), revokeObjectURL: vi.fn() });
    const note = makeNote({
      content: {
        type: "doc",
        content: [paragraph("plan"), { type: "fileAttachment", attrs: { attachmentId: PDF_ID } }],
      },
    });
    const { box } = await renderEditor(note);
    await userEvent.click(within(box).getByRole("button", { name: "Download File" }));
    await waitFor(() => expect(saved).toEqual(["file.pdf"]));
    click.mockRestore();
    fetchMock.mockRestore();
  });
});

describe("review fixes, round 3 (US5)", () => {
  it("an expired link is not mistaken for a missing file", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(JSON.stringify({ statusCode: "400", code: "InvalidJWT" }), { status: 400 }),
      );
    await renderEditor(makeNote({ attachments: [{ ...PDF, status: "attached" }] }));
    await userEvent.click(within(list()).getByRole("button", { name: "Download تقرير.pdf" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Couldn't download the file. Try again."),
    );
    fetchMock.mockRestore();
  });

  it("a file refused at the limit can be retried once there is room", async () => {
    const twenty = Array.from({ length: 20 }, (_, i) =>
      attachment({
        id: `c0000000-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`,
        original_filename: `f${i}.png`,
        status: "attached",
      }),
    );
    files.upload.mockResolvedValue(attachment());
    await renderEditor(makeNote({ attachments: twenty, attachment_count: 20 }));
    await pick(file("photo.png"));
    expect(await within(list()).findByText("A note can have at most 20 files")).toBeInTheDocument();
    expect(files.upload).not.toHaveBeenCalled();
    await userEvent.click(within(list()).getByRole("button", { name: "Remove f0.png" }));
    await userEvent.click(within(list()).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(files.upload).toHaveBeenCalledTimes(1));
  });
});
