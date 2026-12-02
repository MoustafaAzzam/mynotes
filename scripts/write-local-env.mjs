// Writes backend/.env and frontend/.env.local from `supabase status` for the LOCAL stack
// (local development and CI). Secrets are never printed.
// Existing files are kept unless --force is given (CI passes --force).
import { execSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";

const force = process.argv.includes("--force");

// Fixed command string through the shell (finds `supabase.cmd` shims on Windows too).
const raw = execSync("supabase status -o json", {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "ignore"],
});
const status = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));

for (const field of ["API_URL", "PUBLISHABLE_KEY"]) {
  if (typeof status[field] !== "string" || status[field].length === 0) {
    console.error(
      `\`supabase status\` did not report ${field}. Is the stack running, and is the CLI ≥ 2.x?`,
    );
    process.exit(1);
  }
}
const apiUrl = status.API_URL;
const host = new URL(apiUrl).hostname;
if (host !== "127.0.0.1" && host !== "localhost") {
  console.error("Refusing to write env files for a non-local Supabase stack.");
  process.exit(1);
}

function write(relative, lines) {
  const target = new URL(relative, import.meta.url);
  if (existsSync(target) && !force) {
    console.log(`${relative.replace("../", "")} exists; kept (use --force to overwrite).`);
    return;
  }
  writeFileSync(target, lines.join("\n") + "\n");
  console.log(`Wrote ${relative.replace("../", "")}.`);
}

// Local pooler (Supavisor) tenant is `pooler-dev`; the password comes from supabase/seed.sql.
write("../backend/.env", [
  "# Local development values (from `supabase status`). Gitignored — never commit.",
  "ENVIRONMENT=local",
  "DATABASE_URL=postgresql+asyncpg://mynotes_api.pooler-dev:mynotes-api-local-only@127.0.0.1:54329/postgres",
  `SUPABASE_URL=${apiUrl}`,
  `SUPABASE_PUBLISHABLE_KEY=${status.PUBLISHABLE_KEY}`,
  "CORS_ORIGINS=http://localhost:3000",
]);
write("../frontend/.env.local", [
  "# Local development values. Gitignored.",
  `NEXT_PUBLIC_SUPABASE_URL=${apiUrl}`,
  `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=${status.PUBLISHABLE_KEY}`,
  "NEXT_PUBLIC_API_BASE_URL=http://localhost:8000",
]);
