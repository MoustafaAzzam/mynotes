// Writes backend/.env, backend/.env.jobs and frontend/.env.local from `supabase status` for the
// LOCAL stack
// (local development and CI). Secrets are never printed.
// Existing files are kept unless --force is given (CI passes --force).
import { execSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";

const force = process.argv.includes("--force");

const targets = {
  backend: new URL("../backend/.env", import.meta.url),
  jobs: new URL("../backend/.env.jobs", import.meta.url),
  frontend: new URL("../frontend/.env.local", import.meta.url),
};
if (!force && Object.values(targets).every((t) => existsSync(t))) {
  console.log("The local env files exist; kept (use --force to overwrite).");
  process.exit(0);
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

// Fixed command strings through the shell (finds `supabase.cmd` shims on Windows too).
try {
  execSync("supabase --version", { stdio: "ignore" });
} catch {
  fail("The Supabase CLI was not found. Install it first (see specs/001-mynotes-mvp/quickstart.md).");
}
let status;
try {
  const raw = execSync("supabase status -o json", {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  status = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
} catch {
  fail("Could not read `supabase status`. Is the local stack running (`supabase start`)?");
}

for (const field of ["API_URL", "PUBLISHABLE_KEY", "SECRET_KEY"]) {
  if (typeof status[field] !== "string" || status[field].length === 0) {
    fail(`\`supabase status\` did not report ${field}. Is the stack running, and is the CLI ≥ 2.x?`);
  }
}
const apiUrl = status.API_URL;
let host;
try {
  host = new URL(apiUrl).hostname;
} catch {
  fail("`supabase status` reported an API_URL that is not a valid URL.");
}
if (host !== "127.0.0.1" && host !== "localhost") {
  fail("Refusing to write env files for a non-local Supabase stack.");
}

function write(target, lines) {
  const name = target.pathname.split("/").slice(-2).join("/");
  if (existsSync(target) && !force) {
    console.log(`${name} exists; kept (use --force to overwrite).`);
    return;
  }
  writeFileSync(target, lines.join("\n") + "\n");
  console.log(`Wrote ${name}.`);
}

// Local pooler (Supavisor) tenant is `pooler-dev`; the password comes from supabase/seed.sql.
write(targets.backend, [
  "# Local development values (from `supabase status`). Gitignored — never commit.",
  "ENVIRONMENT=local",
  "DATABASE_URL=postgresql+asyncpg://mynotes_api.pooler-dev:mynotes-api-local-only@127.0.0.1:54329/postgres",
  `SUPABASE_URL=${apiUrl}`,
  `SUPABASE_PUBLISHABLE_KEY=${status.PUBLISHABLE_KEY}`,
  "CORS_ORIGINS=http://localhost:3000",
]);
// Privileged values for the cron job only (research R18): the API refuses to start while they
// are in backend/.env, so they get their own file, read by `app.jobs` alone.
write(targets.jobs, [
  "# LOCAL ONLY (git-ignored): privileged values for the cron job against the local stack.",
  "SERVICE_DATABASE_URL=postgresql+asyncpg://postgres:postgres@127.0.0.1:54322/postgres",
  `SUPABASE_SECRET_KEY=${status.SECRET_KEY}`,
]);
write(targets.frontend, [
  "# Local development values. Gitignored.",
  `NEXT_PUBLIC_SUPABASE_URL=${apiUrl}`,
  `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=${status.PUBLISHABLE_KEY}`,
  "NEXT_PUBLIC_API_BASE_URL=http://localhost:8000",
]);
