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
   * True once another account has signed in without a sign-out in this tab. The page is being
   * reloaded and must stay covered until it is (see `track`).
   */
  switchingAccount: boolean;
  /** Closes the session-expired state; ignored while switching accounts. */
  clearSessionExpired: () => void;
  /**
   * Re-reads the session from the shared cookies, e.g. after signing in in another tab (which
   * this tab is not told about when the sign-in finishes on the server in `/auth/callback`).
   */
  recheckSession: () => Promise<void>;
  signOut: () => Promise<void>;
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

/** Where to reload to after an account switch: keep the page, but honour a pending `next`. */
function reloadTarget(): string {
  const { pathname, search } = window.location;
  if (pathname === "/login" || pathname === "/signup") {
    return safeNext(new URLSearchParams(search).get("next"));
  }
  return `${pathname}${search}`;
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
    const unsubscribeExpired = getApiClient().onSessionExpired(() => setSessionExpired(true));
    return () => {
      active = false;
      sub.subscription.unsubscribe();
      unsubscribeExpired();
    };
  }, [track]);

  const clearSessionExpired = useCallback(() => {
    if (!switching.current) setSessionExpired(false);
  }, []);

  const recheckSession = useCallback(async () => {
    // getUser() reads the current cookies and validates the token with the auth server.
    const { data } = await getSupabaseBrowserClient().auth.getUser();
    if (data.user && track(data.user)) setSessionExpired(false);
  }, [track]);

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
