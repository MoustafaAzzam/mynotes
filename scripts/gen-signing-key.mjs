// Generates a local ES256 JWT signing key for the Supabase stack (research R4) and writes it,
// as the JSON array the CLI expects, to supabase/signing_keys.json (gitignored).
// The key is never printed.
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";

const target = new URL("../supabase/signing_keys.json", import.meta.url);
if (existsSync(target) && !process.argv.includes("--force")) {
  console.log("supabase/signing_keys.json already exists (use --force to replace it).");
  process.exit(0);
}
const out = execFileSync("supabase", ["gen", "signing-key", "--algorithm", "ES256"], {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "ignore"],
  shell: process.platform === "win32",
});
const key = JSON.parse(out.slice(out.indexOf("{"), out.lastIndexOf("}") + 1));
if (key.kty !== "EC" || key.alg !== "ES256" || !key.d) {
  console.error("Unexpected signing key format from the Supabase CLI.");
  process.exit(1);
}
writeFileSync(target, JSON.stringify([key], null, 2), { mode: 0o600 });
console.log("Wrote supabase/signing_keys.json (ES256).");
