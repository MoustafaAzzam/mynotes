/**
 * The notes search text, remembered for this tab while the user moves around the app (e.g.
 * opens a note and comes back). It is not in the address and not in browser storage: a
 * reload or a shared link starts without it (owner decision after the US3 review,
 * 2026-12-05).
 */
let remembered = "";

export function rememberedSearch(): string {
  return remembered;
}

export function rememberSearch(text: string): void {
  remembered = text;
}
