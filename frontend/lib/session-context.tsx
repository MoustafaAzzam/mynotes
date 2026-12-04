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
   * reloading and stays covered: nothing on it may be saved under the new account. The cover
   * offers `reloadNow` and `cancelSwitch` so it can never be a dead end (e.g. if a
   * "leave page?" prompt cancels the reload).
   */
  switchingAccount: boolean;
  /** Retries the reload for the new account. */
  reloadNow: () => void;
  /**
   * Signs the new account out of this browser and goes back to "session expired", so the
   * previous account can sign in again and save its work.
   */
  cancelSwitch: () => Promise<void>;
  /** Closes the session-expired state; ignored while switching accounts. */
  clearSessionExpired: () => void;
  /**
   * Re-reads the session from the shared cookies, e.g. after signing in in another tab (which
   * this tab is not told about when the sign-in finishes on the server in `/auth/callback`).
   * Closes the session-expired state only for a token other than the one the API rejected.
   * Resolves to true when it did.
   */
  recheckSession: () => Promise<boolean>;
  signOut: () => Promise<void>;
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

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
  /** The access token in use when the API reported the session expired. */
  const rejectedToken = useRef<string | null>(null);

  /**
   * Another account appearing without a sign-out in this tab (re-login as someone else in the
   * session-expired dialog, or a sign-in in another tab) reloads the page: drafts and cached
   * data of the previous account must never reach the new one. Until the reload commits, the
   * page stays covered (`switchingAccount`) so nothing can be saved under the new account.
   * Returns false when switching.
   */
  const track = useCallback((next: User | null): boolean => {
    if (switching.current) return false;
    if (next) {
      if (lastUserId.current && lastUserId.current !== next.id) {
        switching.current = true;
        setSwitchingAccount(true);
        window.location.replace(reloadTarget());
        return false;
      }
      lastUserId.current = next.id;
    }
    setUser(next);
    return true;
  }, []);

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
    const unsubscribeExpired = getApiClient().onSessionExpired(() => {
      setSessionExpired(true);
      void supabase.auth.getSession().then(({ data }) => {
        rejectedToken.current = data.session?.access_token ?? null;
      });
    });
    return () => {
      active = false;
      sub.subscription.unsubscribe();
      unsubscribeExpired();
    };
  }, [track]);

  const clearSessionExpired = useCallback(() => {
    if (!switching.current) setSessionExpired(false);
  }, []);

  const recheckSession = useCallback(async (): Promise<boolean> => {
    try {
      const supabase = getSupabaseBrowserClient();
      // getUser() reads the current cookies and validates the token with the auth server.
      const { data } = await supabase.auth.getUser();
      if (!data.user || !track(data.user)) return false;
      const { data: current } = await supabase.auth.getSession();
      const token = current.session?.access_token ?? null;
      // The API already refused this exact token; reopening on the next save would loop.
      if (!token || token === rejectedToken.current) return false;
      setSessionExpired(false);
      return true;
    } catch {
      return false;
    }
  }, [track]);

  const reloadNow = useCallback(() => {
    window.location.replace(reloadTarget());
  }, []);

  const cancelSwitch = useCallback(async () => {
    // Ends the new account's session in this browser; lastUserId keeps the previous account.
    await getSupabaseBrowserClient().auth.signOut({ scope: "local" });
    switching.current = false;
    setSwitchingAccount(false);
    setSessionExpired(true);
  }, []);

  const signOut = useCallback(async () => {
    // FR-AUTH-06: end the session in this browser only ("global" would sign out every device).
    // The local session cookies are cleared even when the auth server can't be reached.
    await getSupabaseBrowserClient().auth.signOut({ scope: "local" });
    lastUserId.current = null;
    queryClient.clear();
    setUser(null);
  }, [queryClient]);

  const value = useMemo<SessionContextValue>(
    () => ({
      user,
      loading,
      sessionExpired,
      switchingAccount,
      reloadNow,
      cancelSwitch,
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
      cancelSwitch,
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
