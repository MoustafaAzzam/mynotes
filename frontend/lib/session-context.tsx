"use client";

import type { Session, User } from "@supabase/supabase-js";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

import { getApiClient } from "@/lib/api";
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
  clearSessionExpired: () => void;
  signOut: () => Promise<void>;
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    let active = true;
    void supabase.auth.getUser().then(({ data }) => {
      if (!active) return;
      setUser(data.user ?? null);
      setLoading(false);
    });
    const { data: sub } = supabase.auth.onAuthStateChange(
      (_event: string, session: Session | null) => {
        setUser(session?.user ?? null);
        if (session) setSessionExpired(false);
      },
    );
    const unsubscribeExpired = getApiClient().onSessionExpired(() => setSessionExpired(true));
    return () => {
      active = false;
      sub.subscription.unsubscribe();
      unsubscribeExpired();
    };
  }, []);

  const clearSessionExpired = useCallback(() => setSessionExpired(false), []);
  const signOut = useCallback(async () => {
    await getSupabaseBrowserClient().auth.signOut();
    setUser(null);
  }, []);

  const value = useMemo<SessionContextValue>(
    () => ({
      user,
      loading,
      sessionExpired,
      clearSessionExpired,
      signOut,
      sidebarOpen,
      setSidebarOpen,
    }),
    [user, loading, sessionExpired, clearSessionExpired, signOut, sidebarOpen],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession must be used inside <SessionProvider>");
  return value;
}
