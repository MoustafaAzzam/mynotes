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
let currentToken: string | null = "token-1";
const auth = {
  getUser: vi.fn(),
  getSession: vi.fn(async () => ({
    data: { session: currentToken ? { access_token: currentToken } : null },
  })),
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
  currentToken = "token-1";
  replace.mockReset();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { pathname: "/app/notes/1", search: "?q=x", replace },
  });
});

afterEach(() => {
  Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
});

function Probe() {
  const {
    user,
    sessionExpired,
    switchingAccount,
    signOut,
    clearSessionExpired,
    recheckSession,
    reloadNow,
    cancelSwitch,
  } = useSession();
  return (
    <>
      <p>user:{user?.id ?? "none"}</p>
      <p>expired:{String(sessionExpired)}</p>
      <p>switching:{String(switchingAccount)}</p>
      <button onClick={() => void signOut()}>out</button>
      <button onClick={clearSessionExpired}>clear</button>
      <button onClick={() => void recheckSession()}>recheck</button>
      <button onClick={reloadNow}>reload</button>
      <button onClick={() => void cancelSwitch()}>cancel-switch</button>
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

  it("a different account without a sign-out here reloads the page and keeps it covered", async () => {
    renderProvider();
    await screen.findByText("user:a");
    act(() => expire());
    act(() => listener("SIGNED_IN", { user: { id: "b" } }));
    // The URL (note id, search) belongs to the previous account: start fresh at /app.
    expect(replace).toHaveBeenCalledWith("/app");
    expect(screen.getByText("user:a")).toBeInTheDocument();
    expect(screen.getByText("switching:true")).toBeInTheDocument();
    // The login form's onSuccess must not uncover the previous user's page.
    act(() => screen.getByText("clear").click());
    expect(screen.getByText("expired:true")).toBeInTheDocument();
    act(() => listener("TOKEN_REFRESHED", { user: { id: "b" } }));
    expect(screen.getByText("expired:true")).toBeInTheDocument();
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it("an account switch on /login reloads to the pending safe next", async () => {
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { pathname: "/login", search: "?next=%2Fapp%2Fnotes%2F7", replace },
    });
    renderProvider();
    await screen.findByText("user:a");
    act(() => listener("SIGNED_IN", { user: { id: "b" } }));
    expect(replace).toHaveBeenCalledWith("/app/notes/7");
  });

  it("a cancelled switch reload is never a dead end", async () => {
    renderProvider();
    await screen.findByText("user:a");
    act(() => listener("SIGNED_IN", { user: { id: "b" } }));
    expect(screen.getByText("switching:true")).toBeInTheDocument();
    // E.g. a "leave page?" prompt answered "Stay": the cover offers both ways out.
    act(() => screen.getByText("reload").click());
    expect(replace).toHaveBeenCalledTimes(2);
    await act(async () => screen.getByText("cancel-switch").click());
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(screen.getByText("switching:false")).toBeInTheDocument();
    expect(screen.getByText("expired:true")).toBeInTheDocument();
    // The previous account signs in again and gets its page back, without a reload.
    act(() => listener("SIGNED_IN", { user: { id: "a" } }));
    expect(screen.getByText("expired:false")).toBeInTheDocument();
    expect(replace).toHaveBeenCalledTimes(2);
  });

  it("recheckSession ignores the token the API already rejected", async () => {
    renderProvider();
    await screen.findByText("user:a");
    act(() => expire());
    await waitFor(() => expect(auth.getSession).toHaveBeenCalled());
    await act(async () => screen.getByText("recheck").click());
    expect(screen.getByText("expired:true")).toBeInTheDocument();
  });

  it("recheckSession picks up a same-account sign-in from another tab", async () => {
    renderProvider();
    await screen.findByText("user:a");
    act(() => expire());
    await waitFor(() => expect(auth.getSession).toHaveBeenCalled());
    currentToken = "token-2";
    act(() => screen.getByText("recheck").click());
    await waitFor(() => expect(screen.getByText("expired:false")).toBeInTheDocument());
    expect(auth.getUser).toHaveBeenCalledTimes(2);
  });

  it("recheckSession leaves the dialog up while there is still no session", async () => {
    renderProvider();
    await screen.findByText("user:a");
    act(() => expire());
    auth.getUser.mockResolvedValue({ data: { user: null } });
    await act(async () => screen.getByText("recheck").click());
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
