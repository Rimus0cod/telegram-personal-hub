import json

import pytest

from tools.translate_usda_with_opencode import (
    _catalog_names,
    _extract_text,
    _import_rows,
    _parse_response,
)


def test_extract_text_collects_opencode_json_events():
    events = [
        {"type": "step_start", "part": {}},
        {"type": "text", "part": {"text": "[{\"id\":\"1\", "}},
        {"type": "text", "part": {"text": "\"ru\":\"Томаты\",\"uk\":\"Помідори\"}]"}},
    ]
    response = _extract_text("\n".join(json.dumps(event, ensure_ascii=False) for event in events))
    assert json.loads(response) == [{"id": "1", "ru": "Томаты", "uk": "Помідори"}]


def test_parse_response_requires_exact_complete_ids():
    response = '[{"id":"1","ru":"Томаты","uk":"Помідори"}]'
    assert _parse_response(response, {"1"}) == {
        "1": {"ru": "Томаты", "uk": "Помідори"},
    }
    with pytest.raises(ValueError, match="missing"):
        _parse_response(response, {"1", "2"})


def test_catalog_names_deduplicates_source_names_but_keeps_all_ids():
    names, ids = _catalog_names([
        {"source": "usda", "source_id": "10", "name_original": "Tomatoes, raw"},
        {"source": "usda", "source_id": "11", "name_original": "Tomatoes, raw"},
        {"source": "usda", "source_id": "12", "name_original": "Beans, cooked"},
        {"source": "other", "source_id": "13", "name_original": "ignored"},
    ])
    assert len(names) == 2
    assert ids == {"Tomatoes, raw": ["10", "11"], "Beans, cooked": ["12"]}


def test_import_rows_keep_machine_translations_pending():
    rows = _import_rows({"Tomatoes, raw": {"ru": "Томаты сырые", "uk": "Помідори сирі"}},
                        {"Tomatoes, raw": ["10"]})
    assert len(rows) == 2
    assert {row["language"] for row in rows} == {"ru", "uk"}
    assert all(row["translation_status"] == "machine" for row in rows)
    assert all(row["review_status"] == "pending" for row in rows)
    assert all(row["is_primary"] is False for row in rows)
