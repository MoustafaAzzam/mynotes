"use client";

/**
 * Tag API calls (US3; contracts `listTags`, `createTag`, `renameTag`, `deleteTag`).
 * Components use `tagsApi`; tests mock this module.
 */
import { getApiClient } from "@/lib/api";
import type { components } from "@/lib/api/schema";

export type Tag = components["schemas"]["Tag"];

export const tagKeys = {
  all: ["tags"] as const,
};

export const tagsApi = {
  async list(signal?: AbortSignal): Promise<Tag[]> {
    const res = await getApiClient().get<{ items: Tag[] }>("/api/v1/tags", { signal });
    return res.data.items;
  },

  async create(name: string): Promise<Tag> {
    const res = await getApiClient().post<Tag>("/api/v1/tags", { body: { name } });
    return res.data;
  },

  async rename(tagId: string, name: string): Promise<Tag> {
    const res = await getApiClient().patch<Tag>(`/api/v1/tags/${encodeURIComponent(tagId)}`, {
      body: { name },
    });
    return res.data;
  },

  async remove(tagId: string): Promise<void> {
    await getApiClient().delete(`/api/v1/tags/${encodeURIComponent(tagId)}`);
  },
};
