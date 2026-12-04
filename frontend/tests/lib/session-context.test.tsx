/**
 * T052 — account-switch guard in SessionProvider: a different account appearing without a
 * sign-out in this tab reloads the page, so one user's draft or cache never reaches another.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SessionProvider, useSession } from "@/lib/session-context";

type Listener = (event: string, session: { user: { id: string } } | null) => void;
let listener: Listener = () => {};
const auth = {
  getUser: vi.fn(),
  signOut: vi.fn(),
  onAuthStateChange: vi.fn((cb: Listener) => {
    listener = cb;
    return { data: { subscription: { unsubscribe: vi.fn() } } };
  }),
};
vi.mock("@/lib/supabase/client", () => ({ getSupabaseBrowserClient: () => ({ auth }) }));

let expire: () => void = () => {};
vi.mock("@/lib/api", () => ({
  getApiClient: () => ({
    onSessionExpired: (cb: () => void) => {
      expire = cb;
      return () => {};
    },
  }),
}));

const replace = vi.fn();
const originalLocation = window.location;

beforeEach(() => {
  auth.getUser.mockResolvedValue({ data: { user: { id: "a" } } });
  auth.signOut.mockResolvedValue({ error: null });
  replace.mockReset();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...originalLocation, replace },
  });
});

afterEach(() => {
  Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
});

function Probe() {
  const { user, sessionExpired, signOut } = useSession();
  return (
    <>
      <p>user:{user?.id ?? "none"}</p>
      <p>expired:{String(sessionExpired)}</p>
      <button onClick={() => void signOut()}>out</button>
    </>
  );
}

function renderProvider() {
  const client = new QueryClient();
  const clear = vi.spyOn(client, "clear");
  render(
    <QueryClientProvider client={client}>
      <SessionProvider>
        <Probe />
      </SessionProvider>
    </QueryClientProvider>,
  );
  return { clear };
}

describe("SessionProvider", () => {
  it("re-login as the same account clears the expired flag", async () => {
    renderProvider();
    await screen.findByText("user:a");
    act(() => expire());
    expect(screen.getByText("expired:true")).toBeInTheDocument();
    act(() => listener("SIGNED_IN", { user: { id: "a" } }));
    expect(screen.getByText("expired:false")).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  it("a different account without a sign-out here reloads the page", async () => {
    renderProvider();
    await screen.findByText("user:a");
    act(() => expire());
    act(() => listener("SIGNED_IN", { user: { id: "b" } }));
    expect(replace).toHaveBeenCalledWith("/app");
    expect(screen.getByText("user:a")).toBeInTheDocument();
    expect(screen.getByText("expired:true")).toBeInTheDocument();
  });

  it("signing out here ends only this browser's session and drops cached data", async () => {
    const { clear } = renderProvider();
    await screen.findByText("user:a");
    act(() => screen.getByText("out").click());
    await waitFor(() => expect(screen.getByText("user:none")).toBeInTheDocument());
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(clear).toHaveBeenCalled();
    act(() => listener("SIGNED_IN", { user: { id: "b" } }));
    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByText("user:b")).toBeInTheDocument();
  });
});
