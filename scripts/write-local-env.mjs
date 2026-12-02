// Writes backend/.env and frontend/.env.local from `supabase status` for the LOCAL stack
// (local development and CI). Secrets are never printed. Existing files are overwritten.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const raw = execFileSync("supabase", ["status", "-o", "json"], {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "ignore"],
});
const status = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
const apiUrl = status.API_URL;
const host = new URL(apiUrl).hostname;
if (host !== "127.0.0.1" && host !== "localhost") {
  console.error("Refusing to write env files for a non-local Supabase stack.");
  process.exit(1);
}

// Local pooler (Supavisor) tenant is `pooler-dev`; the password comes from supabase/seed.sql.
writeFileSync(
  new URL("../backend/.env", import.meta.url),
  [
    "# Local development values (from `supabase status`). Gitignored — never commit.",
    "ENVIRONMENT=local",
    "DATABASE_URL=postgresql+asyncpg://mynotes_api.pooler-dev:mynotes-api-local-only@127.0.0.1:54329/postgres",
    `SUPABASE_URL=${apiUrl}`,
    `SUPABASE_PUBLISHABLE_KEY=${status.PUBLISHABLE_KEY}`,
    "CORS_ORIGINS=http://localhost:3000",
    "",
  ].join("\n"),
);
writeFileSync(
  new URL("../frontend/.env.local", import.meta.url),
  [
    "# Local development values. Gitignored.",
    `NEXT_PUBLIC_SUPABASE_URL=${apiUrl}`,
    `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=${status.PUBLISHABLE_KEY}`,
    "NEXT_PUBLIC_API_BASE_URL=http://localhost:8000",
    "",
  ].join("\n"),
);
console.log("Wrote backend/.env and frontend/.env.local for the local stack.");
