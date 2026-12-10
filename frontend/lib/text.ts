/**
 * Whitespace as the API's Python sees it (`str.strip`, `re` \s): JS \s also matches U+FEFF,
 * which Python doesn't, and misses U+001C–U+001F and U+0085, which Python matches (US3 review).
 */
const EDGES = /^(?:[^\S\uFEFF]|[\x1c-\x1f\x85])+|(?:[^\S\uFEFF]|[\x1c-\x1f\x85])+$/g;
const RUNS = /(?:[^\S\uFEFF]|[\x1c-\x1f\x85])+/g;

/** Trim like Python `str.strip()`. */
export function trimPy(text: string): string {
  return text.replace(EDGES, "");
}

/** Collapse whitespace runs like Python `re.sub(r"\s+", " ", …)`. */
export function collapsePy(text: string): string {
  return text.replace(RUNS, " ");
}
