/**
 * Tag names on the client, as close as practical to the server's `normalize_name` and
 * `normalized_name` (US3 review). The server decides; these only avoid needless requests.
 */
import { collapsePy, trimPy } from "@/lib/text";

/** Characters the server ignores when deciding a name is blank (`_INVISIBLE`). */
const INVISIBLE = /[\u200B\u200C\u200D\u2060\uFEFF]/g;

/** Trim like the server (Python `str.strip()`). */
export const trimName = trimPy;

/** True when the server would reject the name as blank. */
export function isBlankName(name: string): boolean {
  return trimPy(name.replace(INVISIBLE, "")) === "";
}

/**
 * The comparison key: NFC, whitespace collapsed, trimmed, lowercase. Lowercasing goes per
 * character because JS lowercases a final Σ by context and Postgres doesn't.
 */
export function comparableName(name: string): string {
  const collapsed = trimPy(collapsePy(name.normalize("NFC")));
  return Array.from(collapsed, (ch) => ch.toLowerCase()).join("");
}
