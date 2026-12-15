"use client";

/**
 * Unsaved-changes guard (T073; research R8; FR-NOTE-05; ui-states #11).
 *
 * The App Router has no "route change start" event, so four mechanisms cover the exits:
 * 1. `beforeunload` for reload and tab close (the browser shows its own prompt);
 * 2. a capture-phase click interceptor for same-origin `<a>` links;
 * 3. `router` (a guarded `push`/`replace`/`back`) for programmatic navigation;
 * 4. a history sentinel for the browser Back button: while dirty, a duplicate entry of the
 *    current page sits on top of the history, so Back lands on this same page and can ask.
 * 2–4 open the "Discard unsaved changes?" dialog; the caller renders it from `confirmOpen`.
 */
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { isForcedLeave } from "@/lib/navigation/forced-leave";
import { createGuardedRouter, type GuardedRouter } from "@/lib/navigation/guarded-router";

const SENTINEL = "__mynotesUnsavedGuard";
const RELEASE_TIMEOUT_MS = 1000;

export interface UnsavedChangesGuard {
  /** The discard dialog should be open. */
  confirmOpen: boolean;
  /** Keep editing (closes the dialog). */
  stay(): void;
  /** Drop the changes and continue the navigation that was asked for. */
  discard(): void;
  /** Guarded programmatic navigation. */
  router: GuardedRouter;
  /** Navigate without asking (the changes are already accounted for). `replace` drops the
   * current page from history (e.g. after it was deleted). */
  leave(href: string, options?: { replace?: boolean }): void;
  /** Remove the Back-button sentinel (after a save). Resolves when history has settled. */
  release(): Promise<void>;
}

function sentinelUrl(): string | null {
  const state: unknown = window.history.state;
  if (state && typeof state === "object" && SENTINEL in state) {
    const value = (state as Record<string, unknown>)[SENTINEL];
    return typeof value === "string" ? value : null;
  }
  return null;
}

export function useUnsavedChangesGuard(isDirty: boolean): UnsavedChangesGuard {
  const router = useRouter();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const dirtyRef = useRef(isDirty);
  const bypassRef = useRef(false);
  const pendingRef = useRef<(() => void) | null>(null);
  const backPendingRef = useRef(false);
  const ignorePopRef = useRef(false);
  const releasingRef = useRef<Promise<void> | null>(null);

  const pushSentinel = useCallback(() => {
    if (sentinelUrl() !== null) return;
    const state: unknown = window.history.state;
    const base = state && typeof state === "object" ? state : {};
    window.history.pushState(
      { ...base, [SENTINEL]: window.location.href },
      "",
      window.location.href,
    );
  }, []);

  const release = useCallback((): Promise<void> => {
    const url = sentinelUrl();
    if (url === null) return Promise.resolve();
    if (releasingRef.current) return releasingRef.current;
    if (url !== window.location.href) {
      // The address changed since the sentinel was pushed (a new note got its id): the entry
      // below shows another page, so don't step back onto it; just unmark this one.
      const state = { ...(window.history.state as Record<string, unknown>) };
      delete state[SENTINEL];
      window.history.replaceState(state, "", window.location.href);
      return Promise.resolve();
    }
    const settled = new Promise<void>((resolve) => {
      const done = () => {
        window.removeEventListener("popstate", done);
        clearTimeout(timer);
        releasingRef.current = null;
        resolve();
      };
      const timer = setTimeout(done, RELEASE_TIMEOUT_MS);
      window.addEventListener("popstate", done);
      ignorePopRef.current = true;
      window.history.back();
    });
    releasingRef.current = settled;
    return settled;
  }, []);

  const request = useCallback((proceed: () => void) => {
    if (!dirtyRef.current || bypassRef.current) {
      proceed();
      return;
    }
    pendingRef.current = proceed;
    backPendingRef.current = false;
    setConfirmOpen(true);
  }, []);

  // Dirty: guard Back with a sentinel. Clean again (saved, or undone): remove it.
  useEffect(() => {
    dirtyRef.current = isDirty;
    if (isDirty) {
      bypassRef.current = false;
      pushSentinel();
    } else {
      void release();
    }
  }, [isDirty, pushSentinel, release]);

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      // A forced leave (the account is gone, US6) must not be stoppable: staying would strand
      // the user on a page where nothing can be saved.
      if (!dirtyRef.current || bypassRef.current || isForcedLeave()) return;
      event.preventDefault();
      // Legacy browsers need returnValue set to show the prompt.
      event.returnValue = "";
    };

    const onClick = (event: MouseEvent) => {
      if (!dirtyRef.current || bypassRef.current || event.defaultPrevented) return;
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return; // new tab / window: this page stays
      }
      const target = event.target instanceof Element ? event.target : null;
      const anchor = target?.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if ((anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download")) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return; // leaving the app: beforeunload asks
      const here = new URL(window.location.href);
      if (url.pathname === here.pathname && url.search === here.search) return; // same page
      event.preventDefault();
      event.stopPropagation();
      const href = `${url.pathname}${url.search}${url.hash}`;
      request(() => void release().then(() => router.push(href)));
    };

    const onPopState = () => {
      if (ignorePopRef.current) {
        ignorePopRef.current = false;
        return;
      }
      if (!dirtyRef.current || bypassRef.current || sentinelUrl() !== null) return;
      // Back took the sentinel off: we're still on this page, one step down. Ask before going
      // further.
      pendingRef.current = () => window.history.back();
      backPendingRef.current = true;
      setConfirmOpen(true);
    };

    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", onPopState);
    };
  }, [release, request, router]);

  const stay = useCallback(() => {
    pendingRef.current = null;
    setConfirmOpen(false);
    if (backPendingRef.current && dirtyRef.current) pushSentinel();
    backPendingRef.current = false;
  }, [pushSentinel]);

  const discard = useCallback(() => {
    const proceed = pendingRef.current;
    pendingRef.current = null;
    backPendingRef.current = false;
    bypassRef.current = true;
    setConfirmOpen(false);
    proceed?.();
  }, []);

  const leave = useCallback(
    (href: string, options?: { replace?: boolean }) => {
      bypassRef.current = true;
      void release().then(() => (options?.replace ? router.replace(href) : router.push(href)));
    },
    [release, router],
  );

  const guardedRouter = useMemo(
    () =>
      createGuardedRouter(
        {
          push: (href) => void release().then(() => router.push(href)),
          replace: (href) => void release().then(() => router.replace(href)),
          back: () => void release().then(() => router.back()),
        },
        request,
      ),
    [release, request, router],
  );

  return { confirmOpen, stay, discard, router: guardedRouter, leave, release };
}
