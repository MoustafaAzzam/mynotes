/**
 * US6 — leaving the app once the account is deleted: one shared path (`leaveDeletedAccount`)
 * used by the gate (any 401 ACCOUNT_DELETED) and the delete dialog. US6 review: it runs once
 * even when both ask, still leaves (with the session cookies removed) when sign-out fails, and
 * can't be stopped by the unsaved-changes prompt.
 */
import { render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AccountDeletedGate } from "@/components/auth/account-deleted-gate";
import { LoginForm } from "@/components/auth/login-form";
import { ApiError } from "@/lib/api/client";
import {
  ACCOUNT_DELETED_LOGIN,
  leaveDeletedAccount,
  resetLeaveDeletedAccount,
  SIGN_OUT_TIMEOUT_MS,
} from "@/lib/auth/leave-deleted-account";
import { useUnsavedChangesGuard } from "@/lib/hooks/useUnsavedChangesGuard";
import { isForcedLeave, resetForcedLeave } from "@/lib/navigation/forced-leave";

const listeners = vi.hoisted(() => new Set<(e: unknown) => void>());
vi.mock("@/lib/api", () => ({
  getApiClient: () => ({
    onAccountDeleted: (listener: (e: unknown) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  }),
}));
const session = vi.hoisted(() => ({ signOut: vi.fn() }));
vi.mock("@/lib/session-context", () => ({ useSession: () => session }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/lib/supabase/client", () => ({ getSupabaseBrowserClient: vi.fn() }));

const replace = vi.fn();
const deleted = new ApiError({ kind: "accountDeleted", status: 401, code: "ACCOUNT_DELETED" });

function setCookie(cookie: string) {
  document.cookie = cookie;
}

beforeEach(() => {
  vi.clearAllMocks();
  listeners.clear();
  resetLeaveDeletedAccount();
  resetForcedLeave();
  vi.stubGlobal("location", { ...window.location, replace });
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const name of ["sb-local-auth-token.0", "sb-local-auth-token.1", "theme"]) {
    document.cookie = `${name}=; Max-Age=0; path=/`;
  }
});

describe("leaveDeletedAccount", () => {
  it("signs out, then loads the login page with the reason", async () => {
    session.signOut.mockResolvedValue(undefined);
    await leaveDeletedAccount(session.signOut);
    expect(session.signOut).toHaveBeenCalledOnce();
    expect(replace).toHaveBeenCalledWith(ACCOUNT_DELETED_LOGIN);
    expect(isForcedLeave()).toBe(true);
  });

  it("runs once when the gate and the dialog both ask", async () => {
    session.signOut.mockResolvedValue(undefined);
    await Promise.all([leaveDeletedAccount(session.signOut), leaveDeletedAccount(session.signOut)]);
    expect(session.signOut).toHaveBeenCalledOnce();
    expect(replace).toHaveBeenCalledOnce();
  });

  it("removes the session cookies itself when signing out fails", async () => {
    setCookie("sb-local-auth-token.0=abc; path=/");
    setCookie("sb-local-auth-token.1=def; path=/");
    setCookie("theme=dark; path=/");
    session.signOut.mockRejectedValue(new Error("storage unavailable"));
    await leaveDeletedAccount(session.signOut);
    expect(document.cookie).not.toContain("sb-local-auth-token");
    expect(document.cookie).toContain("theme=dark");
    expect(replace).toHaveBeenCalledWith(ACCOUNT_DELETED_LOGIN);
  });

  it("leaves anyway when signing out hangs (round 2)", async () => {
    vi.useFakeTimers();
    try {
      setCookie("sb-local-auth-token.0=abc; path=/");
      session.signOut.mockReturnValue(new Promise(() => undefined));
      const done = leaveDeletedAccount(session.signOut);
      expect(replace).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(SIGN_OUT_TIMEOUT_MS);
      await done;
      expect(document.cookie).not.toContain("sb-local-auth-token");
      expect(replace).toHaveBeenCalledWith(ACCOUNT_DELETED_LOGIN);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the unsaved-changes guard no longer asks once the page is leaving", async () => {
    const { result } = renderHook(() => useUnsavedChangesGuard(true));
    expect(result.current).toBeDefined();
    const asked = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(asked);
    expect(asked.defaultPrevented).toBe(true);

    session.signOut.mockResolvedValue(undefined);
    await leaveDeletedAccount(session.signOut);
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(false);
  });
});

describe("AccountDeletedGate", () => {
  it("leaves once on ACCOUNT_DELETED, however often it is reported", async () => {
    session.signOut.mockResolvedValue(undefined);
    render(<AccountDeletedGate />);
    for (const listener of listeners) listener(deleted);
    for (const listener of listeners) listener(deleted);
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith(ACCOUNT_DELETED_LOGIN));
    expect(session.signOut).toHaveBeenCalledOnce();
    expect(replace).toHaveBeenCalledOnce();
  });

  it("stops listening when unmounted", () => {
    const { unmount } = render(<AccountDeletedGate />);
    expect(listeners.size).toBe(1);
    unmount();
    expect(listeners.size).toBe(0);
  });
});

describe("login page", () => {
  it("explains that the account was deleted", () => {
    render(<LoginForm initialError="account_deleted" />);
    expect(screen.getByText(/This account has been deleted/)).toBeInTheDocument();
  });
});
