from messages import MESSAGES, format_welcome, get_msg, resolve_lang


def test_resolve_lang():
    assert resolve_lang("uk") == "uk"
    assert resolve_lang("uk-UA") == "uk"
    assert resolve_lang("UK") == "uk"
    assert resolve_lang("ru") == "ru"
    assert resolve_lang("ru-RU") == "ru"
    assert resolve_lang("en") == "en"
    assert resolve_lang("en-US") == "en"
    assert resolve_lang("de") == "en"
    assert resolve_lang(None) == "en"
    assert resolve_lang("") == "en"


def test_format_welcome_with_and_without_name():
    assert "Алекс" in format_welcome("ru", "Алекс")
    assert "друг" in format_welcome("ru", None)
    assert "друг" in format_welcome("ru", "   ")

    assert "Олег" in format_welcome("uk-UA", "Олег")
    assert "друже" in format_welcome("uk", None)

    assert "Sam" in format_welcome("en", "Sam")
    assert "friend" in format_welcome("en", "")


def test_all_languages_share_keys_and_omit_weather():
    expected_keys = set(MESSAGES["ru"].keys())
    assert expected_keys
    for lang, table in MESSAGES.items():
        assert set(table.keys()) == expected_keys, f"Key mismatch for {lang}"
        for key, text in table.items():
            assert isinstance(text, str) and text.strip(), f"Empty message {lang}.{key}"
            lowered = text.lower()
            assert "weather" not in lowered, f"Stale weather mention in {lang}.{key}"
            assert "погод" not in lowered, f"Stale weather mention in {lang}.{key}"


def test_get_msg_returns_expected_language():
    assert "Personal Hub" in get_msg("ru", "open_app_btn")
    assert "Відкрити" in get_msg("uk", "open_app_btn")
    assert "Open Personal Hub" in get_msg("en", "open_app_btn")
