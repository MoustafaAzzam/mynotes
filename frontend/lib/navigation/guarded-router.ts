/**
 * A router wrapper that asks before leaving a page with unsaved changes (T073; research R8).
 * All in-app navigation from the editor goes through it; links are covered by the click
 * interceptor in `useUnsavedChangesGuard`.
 */
export interface BasicRouter {
  push(href: string): void;
  replace(href: string): void;
  back(): void;
}

export type GuardedRouter = BasicRouter;

/**
 * `request(proceed)` runs `proceed` at once when there is nothing to lose, or after the user
 * chooses Discard.
 */
export function createGuardedRouter(
  router: BasicRouter,
  request: (proceed: () => void) => void,
): GuardedRouter {
  return {
    push: (href) => request(() => router.push(href)),
    replace: (href) => request(() => router.replace(href)),
    back: () => request(() => router.back()),
  };
}
