// @vitest-environment node
/**
 * T044 — `/auth/callback` (research R13, R21): PKCE code exchange for Google sign-in, email
 * verification and password-reset links; safe `next` redirects only.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/auth/callback/route";
import { safeNext } from "@/lib/auth/redirect";

const exchangeCodeForSession = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => ({ auth: { exchangeCodeForSession } }),
}));

const ORIGIN = "http://localhost:3000";

async function callback(query: string) {
  const response = await GET(new NextRequest(`${ORIGIN}/auth/callback${query}`));
  return { status: response.status, location: response.headers.get("location") };
}

beforeEach(() => {
  exchangeCodeForSession.mockReset();
});

describe("GET /auth/callback", () => {
  it("exchanges the code and redirects to `next`", async () => {
    exchangeCodeForSession.mockResolvedValue({ data: { session: {} }, error: null });
    const res = await callback("?code=abc&next=%2Fapp%2Fnotes%2F1");
    expect(exchangeCodeForSession).toHaveBeenCalledWith("abc");
    expect(res.status).toBe(307);
    expect(res.location).toBe(`${ORIGIN}/app/notes/1`);
  });

  it("defaults to /app without `next`", async () => {
    exchangeCodeForSession.mockResolvedValue({ data: { session: {} }, error: null });
    expect((await callback("?code=abc")).location).toBe(`${ORIGIN}/app`);
  });

  it("allows the password-reset page as `next`", async () => {
    exchangeCodeForSession.mockResolvedValue({ data: { session: {} }, error: null });
    const res = await callback("?code=abc&next=%2Fauth%2Freset-password");
    expect(res.location).toBe(`${ORIGIN}/auth/reset-password`);
  });

  it.each([
    "https://evil.example/",
    "//evil.example/app",
    "/\\evil.example",
    "/login",
    "/application",
    "javascript:alert(1)",
  ])("ignores the unsafe next %s", async (next) => {
    exchangeCodeForSession.mockResolvedValue({ data: { session: {} }, error: null });
    const res = await callback(`?code=abc&next=${encodeURIComponent(next)}`);
    expect(res.location).toBe(`${ORIGIN}/app`);
  });

  it("sends a failed exchange (expired, reused or other-browser link) to /auth/verify", async () => {
    exchangeCodeForSession.mockResolvedValue({
      data: { session: null },
      error: { code: "flow_state_expired", message: "x" },
    });
    const res = await callback("?code=old");
    expect(res.location).toBe(`${ORIGIN}/auth/verify?error=link_invalid`);
  });

  it("sends a provider error (e.g. otp_expired) to /auth/verify without exchanging", async () => {
    const res = await callback("?error=access_denied&error_code=otp_expired&error_description=x");
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
    expect(res.location).toBe(`${ORIGIN}/auth/verify?error=link_invalid`);
  });

  it("treats a missing code as an invalid link", async () => {
    const res = await callback("");
    expect(res.location).toBe(`${ORIGIN}/auth/verify?error=link_invalid`);
  });

  it("sends a failed password-reset link to request a new reset link", async () => {
    exchangeCodeForSession.mockResolvedValue({ data: { session: null }, error: { code: "x" } });
    const res = await callback("?code=old&next=%2Fauth%2Freset-password");
    expect(res.location).toBe(`${ORIGIN}/auth/forgot-password?error=link_invalid`);
  });

  it("sends a cancelled or failed Google sign-in back to /login", async () => {
    const res = await callback("?error=access_denied&next=%2Fapp&via=google");
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
    expect(res.location).toBe(`${ORIGIN}/login?error=google&next=%2Fapp`);
  });

  it("follows /auth/done after a Google sign-in from the session-expired dialog", async () => {
    exchangeCodeForSession.mockResolvedValue({ data: { session: {} }, error: null });
    const res = await callback("?code=abc&next=%2Fauth%2Fdone&via=google");
    expect(res.location).toBe(`${ORIGIN}/auth/done`);
  });

  it("treats a thrown exchange as an invalid link", async () => {
    exchangeCodeForSession.mockRejectedValue(new Error("network"));
    const res = await callback("?code=abc");
    expect(res.location).toBe(`${ORIGIN}/auth/verify?error=link_invalid`);
  });
});

describe("safeNext", () => {
  it.each([
    ["/app", "/app"],
    ["/app/", "/app/"],
    ["/app/notes/1?q=x", "/app/notes/1?q=x"],
    ["/app?tag=1", "/app?tag=1"],
    ["/auth/reset-password", "/auth/reset-password"],
    ["/auth/done", "/auth/done"],
    ["/auth/verify", "/app"],
    [null, "/app"],
    ["", "/app"],
    ["app", "/app"],
    ["/apps", "/app"],
    ["//evil", "/app"],
    ["/app/../login", "/app"],
    ["/app\\..\\x", "/app"],
    ["https://localhost:3000/app", "/app"],
  ])("safeNext(%s) = %s", (input, expected) => {
    expect(safeNext(input)).toBe(expected);
  });
});
