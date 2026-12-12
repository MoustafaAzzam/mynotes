/**
 * US6 — once the API answers 401 ACCOUNT_DELETED anywhere in the signed-in app, the user is
 * signed out and sent to the login page, which says why.
 */
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ACCOUNT_DELETED_LOGIN, AccountDeletedGate } from "@/components/auth/account-deleted-gate";
import { LoginForm } from "@/components/auth/login-form";
import { ApiError } from "@/lib/api/client";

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
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/lib/supabase/client", () => ({ getSupabaseBrowserClient: vi.fn() }));

const replace = vi.fn();
const deleted = new ApiError({ kind: "accountDeleted", status: 401, code: "ACCOUNT_DELETED" });

beforeEach(() => {
  vi.clearAllMocks();
  listeners.clear();
  vi.stubGlobal("location", { ...window.location, replace });
});
afterEach(() => vi.unstubAllGlobals());

describe("AccountDeletedGate", () => {
  it("signs out once and loads the login page with the reason", async () => {
    session.signOut.mockResolvedValue(undefined);
    render(<AccountDeletedGate />);
    for (const listener of listeners) listener(deleted);
    for (const listener of listeners) listener(deleted);
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith(ACCOUNT_DELETED_LOGIN));
    expect(session.signOut).toHaveBeenCalledOnce();
    expect(replace).toHaveBeenCalledOnce();
  });

  it("leaves even when signing out fails", async () => {
    session.signOut.mockRejectedValue(new Error("offline"));
    render(<AccountDeletedGate />);
    for (const listener of listeners) listener(deleted);
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith(ACCOUNT_DELETED_LOGIN));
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
