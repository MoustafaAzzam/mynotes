"use client";

import type { Session, User } from "@supabase/supabase-js";
import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { getApiClient } from "@/lib/api";
import { safeNext } from "@/lib/auth/redirect";
import { isForcedLeave } from "@/lib/navigation/forced-leave";
import { rememberSearch } from "@/lib/notes/search-memory";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

/**
 * Session + workspace UI state (T037; research R21). A small React context; no global state
 * library. Drafts never live here: they stay in the editor's local state (memory only).
 */
interface SessionContextValue {
  user: User | null;
  loading: boolean;
  /** True after the API reported 401 even after one refresh (ui-states #17). */
  sessionExpired: boolean;
  /**
   * True once another account has signed in without a sign-out in this tab. The page is
   * replaced for good (`AccountSwitchGate` unmounts it) and reloads: nothing on it may be saved
   * under, or shown to, the new account. There is deliberately no way back to the old page
   * (T055 review round 3); the cover only offers `reloadNow`, so a cancelled reload is never a
   * dead end.
   */
  switchingAccount: boolean;
  /** Reloads for the new account (again, if a "leave page?" prompt cancelled the first one). */
  reloadNow: () => void;
  /** Closes the session-expired state; ignored while switching accounts. */
  clearSessionExpired: () => void;
  /**
   * Re-reads the session from the shared cookies, e.g. after signing in in another tab (which
   * this tab is not told about when the sign-in finishes on the server in `/auth/callback`).
   * Never rejects.
   */
  recheckSession: () => Promise<RecheckResult>;
  signOut: () => Promise<void>;
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
}

/** `restored`: signed in again; `signedOut`: still no session; `error`: couldn't check. */
export type RecheckResult = "restored" | "signedOut" | "error";

const SessionContext = createContext<SessionContextValue | null>(null);

/** No answer, a server fault, a rate limit, or an unparseable response: not "signed out". */
function isOutage(error: { status?: number }): boolean {
  const { status } = error;
  return status === undefined || status === 0 || status === 429 || status >= 500;
}

/**
 * Where to reload to after an account switch. On `/login` or `/signup` the new account chose
 * where to go (`next`). Anywhere else the URL belongs to the previous account (note ids, search
 * terms), so start fresh at `/app`.
 */
function reloadTarget(): string {
  const { pathname, search } = window.location;
  if (pathname === "/login" || pathname === "/signup") {
    return safeNext(new URLSearchParams(search).get("next"));
  }
  return "/app";
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [switchingAccount, setSwitchingAccount] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const queryClient = useQueryClient();
  /** The last account seen in this tab; cleared only by a deliberate sign-out here. */
  const lastUserId = useRef<string | null>(null);
  const switching = useRef(false);

  /**
   * Another account appearing without a sign-out in this tab (re-login as someone else in the
   * session-expired dialog, or a sign-in in another tab) reloads the page: drafts and cached
   * data of the previous account must never reach the new one. The page stays covered
   * (`switchingAccount`) from then on, so nothing can be saved under the new account, and the
   * query cache is dropped. Returns false when switching.
   */
  const track = useCallback(
    (next: User | null): boolean => {
      if (switching.current) return false;
      if (next) {
        if (lastUserId.current && lastUserId.current !== next.id) {
          switching.current = true;
          setSwitchingAccount(true);
          queryClient.clear();
          window.location.replace(reloadTarget());
          return false;
        }
        lastUserId.current = next.id;
      } else {
        rememberSearch(""); // signed out (here or elsewhere): the search text goes too
      }
      setUser(next);
      return true;
    },
    [queryClient],
  );

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    let active = true;

    void supabase.auth.getUser().then(({ data }) => {
      if (!active) return;
      track(data.user ?? null);
      setLoading(false);
    });
    const { data: sub } = supabase.auth.onAuthStateChange(
      (_event: string, session: Session | null) => {
        if (track(session?.user ?? null) && session) setSessionExpired(false);
      },
    );
    // Not while leaving a deleted account: queries fail without a session for a moment before
    // the login page loads (US6 review round 2).
    const unsubscribeExpired = getApiClient().onSessionExpired(() => {
      if (!isForcedLeave()) setSessionExpired(true);
    });

    // A sign-in finished on the server (`/auth/callback`: Google, email link) in another tab
    // changes the shared cookies without telling this tab. Check whenever the user comes back,
    // before they can save anything here (T055 review round 4). getSession() reads the cookies
    // locally; it is only used to start the switch cover, never to grant anything.
    const onReturn = () => {
      if (document.visibilityState !== "visible") return;
      void supabase.auth
        .getSession()
        .then(({ data }) => {
          const current = data.session?.user;
          if (current && lastUserId.current && current.id !== lastUserId.current) track(current);
        })
        .catch(() => {});
    };
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);

    return () => {
      active = false;
      sub.subscription.unsubscribe();
      unsubscribeExpired();
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [track]);

  const clearSessionExpired = useCallback(() => {
    if (!switching.current) setSessionExpired(false);
  }, []);

  const recheckSession = useCallback(async (): Promise<RecheckResult> => {
    try {
      // getUser() reads the current cookies and validates the token with the auth server.
      const { data, error } = await getSupabaseBrowserClient().auth.getUser();
      if (!data.user) return error && isOutage(error) ? "error" : "signedOut";
      // A different account starts the switch cover instead.
      if (!track(data.user)) return "signedOut";
      setSessionExpired(false);
      return "restored";
    } catch {
      return "error";
    }
  }, [track]);

  const reloadNow = useCallback(() => {
    window.location.replace(reloadTarget());
  }, []);

  const signOut = useCallback(async () => {
    // FR-AUTH-06: end the session in this browser only ("global" would sign out every device).
    // The local session cookies are cleared even when the auth server can't be reached.
    await getSupabaseBrowserClient().auth.signOut({ scope: "local" });
    lastUserId.current = null;
    queryClient.clear();
    rememberSearch(""); // never carried over to the next account on this tab (US3 review)
    setUser(null);
  }, [queryClient]);

  const value = useMemo<SessionContextValue>(
    () => ({
      user,
      loading,
      sessionExpired,
      switchingAccount,
      reloadNow,
      clearSessionExpired,
      recheckSession,
      signOut,
      sidebarOpen,
      setSidebarOpen,
    }),
    [
      user,
      loading,
      sessionExpired,
      switchingAccount,
      reloadNow,
      clearSessionExpired,
      recheckSession,
      signOut,
      sidebarOpen,
    ],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession must be used inside <SessionProvider>");
  return value;
}
