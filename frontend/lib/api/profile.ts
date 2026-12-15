"use client";

/**
 * Profile and account API calls (US6; contracts `getProfile`, `updateProfile`, `putAvatar`,
 * `deleteAvatar`, `requestAccountDeletion`) and the avatar pre-checks (for usability only; the
 * API and the bucket enforce the real rules). Components use `profileApi`; tests mock it.
 */
import { getApiClient } from "@/lib/api";
import type { components } from "@/lib/api/schema";

export type Profile = components["schemas"]["Profile"];
export type DeletionScheduled = components["schemas"]["DeletionScheduled"];

/** Same as the API default (AVATAR_MAX_BYTES). */
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
/** Same as the API (profiles.schemas.DISPLAY_NAME_MAX). */
export const DISPLAY_NAME_MAX = 80;
/** The phrase the user types to confirm account deletion (ui-states #16). */
export const DELETE_PHRASE = "DELETE";

const AVATAR_EXTENSIONS = ["jpg", "jpeg", "png", "webp"] as const;
export const AVATAR_ACCEPT = ".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp";

export const AVATAR_PRECHECK_MESSAGES = {
  type: "Choose a JPEG, PNG or WebP image.",
  tooLarge: "The image is larger than 2 MB.",
  empty: "The file is empty.",
} as const;

/** The API refused the file (415) after the precheck passed: its type or its contents. */
export const AVATAR_REFUSED_MESSAGE =
  "Choose a JPEG, PNG or WebP image whose contents match its file type.";

/** A reason the image can't be uploaded, or null when it may be sent. */
export function precheckAvatar(file: File): string | null {
  const dot = file.name.lastIndexOf(".");
  const ext = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : "";
  if (!(AVATAR_EXTENSIONS as readonly string[]).includes(ext)) return AVATAR_PRECHECK_MESSAGES.type;
  if (file.size > AVATAR_MAX_BYTES) return AVATAR_PRECHECK_MESSAGES.tooLarge;
  if (file.size === 0) return AVATAR_PRECHECK_MESSAGES.empty;
  return null;
}

export const profileKeys = {
  all: ["profile"] as const,
};

export const profileApi = {
  async get(signal?: AbortSignal): Promise<Profile> {
    return (await getApiClient().get<Profile>("/api/v1/profile", { signal })).data;
  },

  /** `null` removes the name. */
  async updateDisplayName(displayName: string | null): Promise<Profile> {
    const res = await getApiClient().patch<Profile>("/api/v1/profile", {
      body: { display_name: displayName },
    });
    return res.data;
  },

  async putAvatar(file: File): Promise<Profile> {
    const body = new FormData();
    body.append("file", file, file.name);
    return (await getApiClient().put<Profile>("/api/v1/profile/avatar", { body })).data;
  },

  async removeAvatar(): Promise<Profile> {
    return (await getApiClient().delete<Profile>("/api/v1/profile/avatar")).data;
  },

  async requestDeletion(): Promise<DeletionScheduled> {
    const res = await getApiClient().delete<DeletionScheduled>("/api/v1/profile", {
      body: { confirm: DELETE_PHRASE },
    });
    return res.data;
  },
};

// Python's `str.isspace()` set, which `str.strip()` removes; JS `trim()` differs (it keeps
// U+001C–U+001F and U+0085, and removes U+FEFF).
const PY_SPACE = "\t\n\v\f\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000";
const PY_STRIP = new RegExp(`^[${PY_SPACE}]+|[${PY_SPACE}]+$`, "g");

/** Trim as the API does (Python `str.strip()`). */
export function stripLikePython(value: string): string {
  return value.replace(PY_STRIP, "");
}
