/**
 * Tag names on the client, as close as practical to the server's `normalize_name` and
 * `normalized_name` (US3 review). The server decides; these only avoid needless requests.
 * Whitespace follows Python's `str.isspace`: JS `\s` also matches U+FEFF (not whitespace in
 * Python) and misses U+001C–U+001F and U+0085 (whitespace in Python).
 */
const EDGES = /^(?:[^\S\uFEFF]|[\x1c-\x1f\x85])+|(?:[^\S\uFEFF]|[\x1c-\x1f\x85])+$/g;
const RUNS = /(?:[^\S\uFEFF]|[\x1c-\x1f\x85])+/g;

/** Trim like Python `str.strip()`. */
export function trimName(name: string): string {
  return name.replace(EDGES, "");
}

/**
 * The comparison key: NFC, whitespace collapsed, trimmed, lowercase. Lowercasing goes per
 * character because JS lowercases a final Σ by context and Postgres doesn't.
 */
export function comparableName(name: string): string {
  const collapsed = trimName(name.normalize("NFC").replace(RUNS, " "));
  return Array.from(collapsed, (c) => c.toLowerCase()).join("");
}
