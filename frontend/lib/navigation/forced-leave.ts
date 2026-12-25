/**
 * A page-wide "we are leaving and must not be stopped" flag (US6 review). Set when the account
 * is gone: the unsaved-changes guard then lets the page go without the browser's "Leave site?"
 * prompt, because staying would leave the user on a page where nothing can work.
 */
let forced = false;

export function forceLeave(): void {
  forced = true;
}

export function isForcedLeave(): boolean {
  return forced;
}

/** Tests only. */
export function resetForcedLeave(): void {
  forced = false;
}
