"use client";

/**
 * Notes API calls (US2, US3; contracts `listNotes`, `getNote`, `createNote`, `saveNote`).
 * Components and hooks use `notesApi`; tests mock this module.
 */
import { getApiClient } from "@/lib/api";
import type { components } from "@/lib/api/schema";

export type Note = components["schemas"]["Note"];
export type NoteSummary = components["schemas"]["NoteSummary"];
export type NotePage = components["schemas"]["NotePage"];
export type NoteCreate = components["schemas"]["NoteCreate"];
export type NoteSave = components["schemas"]["NoteSave"];

export type NoteSort = "updated_at" | "created_at" | "title";
export type SortOrder = "asc" | "desc";

/** What the list shows (URL query `q`, `tag`, `sort`, `order`; research R21). */
export interface ListParams {
  q: string;
  tagId: string | null;
  sort: NoteSort;
  order: SortOrder;
}

export const DEFAULT_LIST_PARAMS: ListParams = {
  q: "",
  tagId: null,
  sort: "updated_at",
  order: "desc",
};

export const noteKeys = {
  all: ["notes"] as const,
  /** Prefix of every list query: invalidate this after a save. */
  list: () => ["notes", "list"] as const,
  listOf: (params: ListParams) => ["notes", "list", params] as const,
  detail: (id: string) => ["notes", "detail", id] as const,
};

/** Notes per page (FR-LIST-01). */
export const PAGE_SIZE = 30;

export const notesApi = {
  async list(params: ListParams, cursor: string | null, signal?: AbortSignal): Promise<NotePage> {
    const res = await getApiClient().get<NotePage>("/api/v1/notes", {
      query: {
        q: params.q.trim() || undefined,
        tag_id: params.tagId ?? undefined,
        sort: params.sort,
        order: params.order,
        limit: PAGE_SIZE,
        cursor: cursor ?? undefined,
      },
      signal,
    });
    return res.data;
  },

  async get(noteId: string, signal?: AbortSignal): Promise<Note> {
    const res = await getApiClient().get<Note>(`/api/v1/notes/${encodeURIComponent(noteId)}`, {
      signal,
    });
    return res.data;
  },

  async create(body: NoteCreate): Promise<Note> {
    const res = await getApiClient().post<Note>("/api/v1/notes", { body });
    return res.data;
  },

  async save(noteId: string, version: number, body: NoteSave): Promise<Note> {
    const res = await getApiClient().patch<Note>(`/api/v1/notes/${encodeURIComponent(noteId)}`, {
      body,
      headers: { "If-Match": `"${version}"` },
    });
    return res.data;
  },

  /** Permanent delete (FR-NOTE-07): 204, or a `notFound` ApiError when it is already gone. */
  async remove(noteId: string): Promise<void> {
    await getApiClient().delete(`/api/v1/notes/${encodeURIComponent(noteId)}`);
  },
};

export type NotesApi = typeof notesApi;
