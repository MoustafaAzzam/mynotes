"""Write the FastAPI-generated OpenAPI document to a file (research R17).

Used by `pnpm -C frontend gen:api` to generate TypeScript types. Builds the app with
placeholder settings, so no database, secrets or running server are needed.

    uv run python scripts/export_openapi.py <output.json>
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("usage: export_openapi.py <output.json>")
    settings = Settings(  # type: ignore[call-arg]
        _env_file=None,
        environment="local",
        database_url="postgresql+asyncpg://placeholder:placeholder@127.0.0.1:1/postgres",
        supabase_url="http://127.0.0.1:54321",
        supabase_publishable_key="placeholder",
    )
    schema = create_app(settings).openapi()
    out = Path(sys.argv[1])
    out.write_text(json.dumps(schema, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
