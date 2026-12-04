"use client";

/**
 * Notes API calls (US2; contracts `listNotes`, `getNote`, `createNote`, `saveNote`).
 * Components and hooks use `notesApi`; tests mock this module.
 */
import { getApiClient } from "@/lib/api";
import type { components } from "@/lib/api/schema";

export type Note = components["schemas"]["Note"];
export type NoteSummary = components["schemas"]["NoteSummary"];
export type NotePage = components["schemas"]["NotePage"];
export type NoteCreate = components["schemas"]["NoteCreate"];
export type NoteSave = components["schemas"]["NoteSave"];

export const noteKeys = {
  all: ["notes"] as const,
  list: () => ["notes", "list"] as const,
  detail: (id: string) => ["notes", "detail", id] as const,
};

/** US2 shows the most recent notes; paging and search arrive with US3 (T090/T093). */
export const LIST_LIMIT = 100;

export const notesApi = {
  async list(signal?: AbortSignal): Promise<NotePage> {
    const res = await getApiClient().get<NotePage>("/api/v1/notes", {
      query: { limit: LIST_LIMIT },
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
};

export type NotesApi = typeof notesApi;
