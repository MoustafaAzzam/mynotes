"""T102 — the privileged job code stays out of the web service (research R2, R18).

`app.jobs` holds the owner-role database engine and the Storage secret key. If any module in
`app/core`, `app/modules` or `app/api` (or `app.main`) imported it, the web process could reach
privileged access by accident. This test reads every source file's imports.
"""

from __future__ import annotations

import ast
from pathlib import Path

APP = Path(__file__).resolve().parents[2] / "app"
WEB_SIDE = [APP / "core", APP / "modules", APP / "api", APP / "main.py"]


def _imports(path: Path) -> set[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    found: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            found.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module and node.level == 0:
            found.add(node.module)
            found.update(f"{node.module}.{alias.name}" for alias in node.names)
    return found


def _web_files() -> list[Path]:
    files: list[Path] = []
    for root in WEB_SIDE:
        files.extend([root] if root.is_file() else sorted(root.rglob("*.py")))
    return files


def test_web_code_never_imports_the_jobs_package() -> None:
    files = _web_files()
    assert len(files) > 10  # the walk found the code
    offenders = {
        str(path.relative_to(APP)): sorted(
            m for m in _imports(path) if m.split(".")[:2] == ["app", "jobs"]
        )
        for path in files
    }
    assert {k: v for k, v in offenders.items() if v} == {}


def test_the_check_would_catch_an_import(tmp_path: Path) -> None:
    bad = tmp_path / "bad.py"
    bad.write_text("from app.jobs.service_db import create_service_engine\nimport app.jobs\n")
    assert {"app.jobs.service_db", "app.jobs"} <= _imports(bad)
