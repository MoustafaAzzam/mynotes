/**
 * Hands "just saved" from a new note's editor to the editor that opens at the note's own
 * address after the first save, so the badge keeps saying "Saved · just now" (US2 review).
 */
const WINDOW_MS = 10_000;
const recent = new Map<string, number>();

export function rememberSave(noteId: string, at: number): void {
  recent.set(noteId, at);
}

/** When the note was saved, if that was within the last few seconds. */
export function recentSave(noteId: string, now = Date.now()): number | null {
  const at = recent.get(noteId);
  if (at === undefined) return null;
  if (now - at > WINDOW_MS) {
    recent.delete(noteId);
    return null;
  }
  return at;
}
