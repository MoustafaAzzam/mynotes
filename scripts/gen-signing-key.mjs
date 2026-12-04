// Generates a local ES256 JWT signing key for the Supabase stack (research R4) and writes it,
// as the JSON array the CLI expects, to supabase/signing_keys.json (gitignored).
// The key is never printed.
import { execSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const target = new URL("../supabase/signing_keys.json", import.meta.url);
if (existsSync(target) && !process.argv.includes("--force")) {
  console.log("supabase/signing_keys.json already exists (use --force to replace it).");
  process.exit(0);
}
// The CLI reads supabase/config.jsonc first, and that points at this file: on a fresh checkout
// (CI) the file must exist before the CLI can run. Start from an empty key list.
writeFileSync(target, "[]", { mode: 0o600 });

// A fixed command string run through the shell: this also finds npm-installed CLIs, which on
// Windows are `supabase.cmd` shims that Node refuses to start without a shell.
// CLI 3.x writes the key into the configured file (answering its overwrite prompt with the
// default "yes", since stdin is closed); older CLIs printed it on stdout. Both are handled.
// stderr is shown so a CLI failure explains itself; it never contains the key.
const out = execSync("supabase gen signing-key --algorithm ES256", {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "inherit"],
});

let keys;
if (out.includes("{")) {
  keys = [JSON.parse(out.slice(out.indexOf("{"), out.lastIndexOf("}") + 1))];
} else {
  keys = JSON.parse(readFileSync(target, "utf8"));
}
const [key] = Array.isArray(keys) ? keys : [];
if (keys.length !== 1 || key.kty !== "EC" || key.alg !== "ES256" || !key.d) {
  console.error("Unexpected signing key format from the Supabase CLI.");
  process.exit(1);
}
writeFileSync(target, JSON.stringify([key], null, 2), { mode: 0o600 });
console.log("Wrote supabase/signing_keys.json (ES256).");
