from tools.api_index import DOC, render


def test_documented_routes_match_fastapi():
    assert DOC.read_text(encoding="utf-8") == render(), "Run python -m tools.api_index"
