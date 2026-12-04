/** T055 review — the reset-password page offers its form only to a fresh email-link session. */
import { describe, expect, it } from "vitest";

import { isRecentEmailLinkSession, RECOVERY_WINDOW_SECONDS } from "@/lib/auth/recovery";

const NOW = 1_800_000_000;

function token(payload: unknown): string {
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  return `${b64({ alg: "ES256" })}.${b64(payload)}.sig`;
}

describe("isRecentEmailLinkSession", () => {
  it.each(["recovery", "otp", "magiclink"])("accepts a fresh %s session", (method) => {
    expect(isRecentEmailLinkSession(token({ amr: [{ method, timestamp: NOW - 60 }] }), NOW)).toBe(
      true,
    );
  });

  it.each(["password", "oauth"])("refuses a %s session", (method) => {
    expect(isRecentEmailLinkSession(token({ amr: [{ method, timestamp: NOW }] }), NOW)).toBe(false);
  });

  it("refuses an email-link session older than the link lifetime", () => {
    const old = NOW - RECOVERY_WINDOW_SECONDS - 1;
    expect(isRecentEmailLinkSession(token({ amr: [{ method: "otp", timestamp: old }] }), NOW)).toBe(
      false,
    );
  });

  it.each([undefined, "", "garbage", "a.!!!.c", token({}), token({ amr: "otp" })])(
    "refuses a missing or malformed token (%s)",
    (value) => {
      expect(isRecentEmailLinkSession(value, NOW)).toBe(false);
    },
  );
});
