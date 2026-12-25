/**
 * T052 — account-switch guard in SessionProvider: a different account appearing without a
 * sign-out in this tab reloads the page, so one user's draft or cache never reaches another.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { forceLeave, resetForcedLeave } from "@/lib/navigation/forced-leave";
import { rememberedSearch, rememberSearch } from "@/lib/notes/search-memory";
import { SessionProvider, useSession } from "@/lib/session-context";

type Listener = (event: string, session: { user: { id: string } } | null) => void;
let listener: Listener = () => {};
let cookieUser: { id: string } | null = { id: "a" };
const auth = {
  getUser: vi.fn(),
  getSession: vi.fn(async () => ({ data: { session: cookieUser ? { user: cookieUser } : null } })),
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
  cookieUser = { id: "a" };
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
  it("shows no 'session expired' while leaving a deleted account (US6 review round 2)", async () => {
    renderProvider();
    await screen.findByText("user:a");
    forceLeave();
    try {
      act(() => expire());
      expect(screen.getByText("expired:false")).toBeInTheDocument();
    } finally {
      resetForcedLeave();
    }
  });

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

  it("an account switch drops cached data, and a cancelled reload can be retried", async () => {
    const { clear } = renderProvider();
    await screen.findByText("user:a");
    act(() => listener("SIGNED_IN", { user: { id: "b" } }));
    expect(screen.getByText("switching:true")).toBeInTheDocument();
    expect(clear).toHaveBeenCalled();
    // E.g. a "leave page?" prompt answered "Stay": the cover's Reload tries again.
    act(() => screen.getByText("reload").click());
    expect(replace).toHaveBeenCalledTimes(2);
    // There is no way back to the old page: even the old account can't uncover it.
    act(() => listener("SIGNED_IN", { user: { id: "a" } }));
    expect(screen.getByText("switching:true")).toBeInTheDocument();
  });

  it("recheckSession picks up a same-account sign-in from another tab", async () => {
    renderProvider();
    await screen.findByText("user:a");
    act(() => expire());
    act(() => screen.getByText("recheck").click());
    await waitFor(() => expect(screen.getByText("expired:false")).toBeInTheDocument());
    expect(auth.getUser).toHaveBeenCalledTimes(2);
  });

  it("coming back to the tab after another account signed in elsewhere starts the switch", async () => {
    renderProvider();
    await screen.findByText("user:a");
    // Same account in the cookies: nothing happens.
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(screen.getByText("switching:false")).toBeInTheDocument();
    // A Google or email-link sign-in finished on the server in another tab (no event here).
    cookieUser = { id: "b" };
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(screen.getByText("switching:true")).toBeInTheDocument();
    expect(replace).toHaveBeenCalledWith("/app");
  });

  it("recheckSession reports an outage instead of 'signed out'", async () => {
    let result = "";
    function Check() {
      const { recheckSession } = useSession();
      return <button onClick={() => void recheckSession().then((r) => (result = r))}>check</button>;
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SessionProvider>
          <Check />
        </SessionProvider>
      </QueryClientProvider>,
    );
    for (const [status, expected] of [
      [503, "error"],
      [429, "error"],
      [0, "error"],
      [undefined, "error"],
      [400, "signedOut"],
    ] as const) {
      auth.getUser.mockResolvedValue({ data: { user: null }, error: { status } });
      await act(async () => screen.getByText("check").click());
      await waitFor(() => expect(result).toBe(expected));
      result = "";
    }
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
    rememberSearch("private words"); // the list's search text, kept for the tab
    act(() => screen.getByText("out").click());
    await waitFor(() => expect(screen.getByText("user:none")).toBeInTheDocument());
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(clear).toHaveBeenCalled();
    expect(rememberedSearch()).toBe(""); // the next account never sees it
    act(() => listener("SIGNED_IN", { user: { id: "b" } }));
    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByText("user:b")).toBeInTheDocument();
  });
});
