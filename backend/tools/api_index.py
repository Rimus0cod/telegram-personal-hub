"""Render the HTTP route index without connecting to a database."""
from pathlib import Path

from app.main import app

DOC = Path(__file__).resolve().parents[2] / "docs" / "API.md"


def render() -> str:
    source = DOC.read_text(encoding="utf-8")
    before, rest = source.split("<!-- routes -->")
    _, after = rest.split("<!-- /routes -->")
    rows = ["<!-- routes -->", "| Path | Methods |", "| --- | --- |"]
    for path, methods in sorted(app.openapi()["paths"].items()):
        verbs = ", ".join(sorted(key.upper() for key in methods if key in
                                {"get", "post", "put", "patch", "delete", "head", "options", "trace"}))
        rows.append(f"| `{path}` | {verbs} |")
    rows.append("<!-- /routes -->")
    return before + "\n".join(rows) + after


if __name__ == "__main__":
    DOC.write_text(render(), encoding="utf-8")
