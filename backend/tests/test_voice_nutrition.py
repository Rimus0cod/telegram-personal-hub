"""Tests for local voice/text nutrition parsing and user isolation."""

import base64
import json

import httpx
import pytest

from app.models.models import CatalogItem, PersonalFood
from app.services import voice_nutrition


@pytest.mark.parametrize(("phrase", "query", "grams"), [
    ("двісті грамів гречки", "гречки", 200),
    ("двести граммов творога", "творога", 200),
    ("дві груші", "груші", 300),
    ("дві ложки сметани", "сметани", 30),
    ("з’їв 150г вівсянки", "вівсянки", 150),
    ("півтора літра молока", "молока", 1500),
    ("сьогодні з'їв дві груші", "груші", 300),
    ("одне яблуко", "яблуко", 150),
])
def test_spoken_unit_boundaries(phrase, query, grams):
    normalized = voice_nutrition._normalize_spoken_numbers(phrase)
    assert voice_nutrition._parse_clause(normalized)[:2] == (query, grams)


def test_uk_fat_and_multiple_meals(api):
    _seed_catalog(api.db)
    body = api.client.post("/api/v1/nutrition/parse-text", json={
        "lang": "uk", "text": "На сніданок з’їв двісті грамів сиру, п’ять відсотків жирності, на обід банан",
    }).json()
    assert [(i["name"], i["grams"], i["meal_type"]) for i in body["items"]] == [
        ("Сир кисломолочний 5%", 200, "breakfast"), ("Банан", 120, "lunch"),
    ]


def test_inflected_eggs(api):
    api.db.add(PersonalFood(user_id=api.user1.id, name="Яйце", kcal=155, serving_size=55))
    api.db.commit()
    for phrase in ("два варених яйця", "два яйца", "три яйця"):
        item = voice_nutrition.parse_nutrition_text(api.db, api.user1, phrase, "uk")["items"][0]
        assert item["matched"] and item["name"] == "Яйце"
        assert item["grams"] == (165 if phrase.startswith("три") else 110)


def test_language_and_explicit_consent(api, monkeypatch):
    calls = []
    def local(audio, content_type, lang=None):
        calls.append(lang)
        return "банан"
    monkeypatch.setattr("app.api.nutrition.transcribe_audio", local)
    monkeypatch.setattr("app.core.config.VOICE_GEMINI_API_KEY", "test")
    monkeypatch.setattr("app.core.config.VOICE_GEMINI_ENABLED", True)
    def unexpected(*args, **kwargs):
        pytest.fail("No Gemini call expected")
    monkeypatch.setattr(httpx.AsyncClient, "post", unexpected)
    route = "/api/v1/nutrition/voice-parse?lang=ru"
    assert api.client.get("/api/v1/nutrition/voice-options").json() == {"gemini": True}
    for suffix in ["", "&speech_lang=uk", "&speech_lang=auto"]:
        assert api.client.post(route + suffix, content=b"voice").status_code == 200
    monkeypatch.setattr("app.core.config.VOICE_GEMINI_ENABLED", False)
    assert api.client.get("/api/v1/nutrition/voice-options").json() == {"gemini": False}
    assert api.client.post(route + "&cloud=true", content=b"voice").status_code == 200
    assert calls == ["ru", "uk", None, "ru"]
    assert api.client.post(route + "&speech_lang=zz", content=b"voice").status_code == 422


@pytest.fixture
def cloud(monkeypatch):
    monkeypatch.setattr("app.core.config.VOICE_GEMINI_ENABLED", True)
    monkeypatch.setattr("app.core.config.VOICE_GEMINI_API_KEY", "test-key")
    return "/api/v1/nutrition/voice-parse?lang=uk&cloud=true"


def test_gemini_private_match_and_catalog_macros(api, cloud, monkeypatch):
    _seed_catalog(api.db)
    api.db.add(PersonalFood(user_id=api.user1.id, name="Особистий коктейль", kcal=200, serving_size=50))
    api.db.commit()
    async def post(self, url, **kw):
        assert "test-key" not in url and kw["headers"]["x-goog-api-key"] == "test-key"
        payload = kw["json"]
        assert "Spoken language hint: Ukrainian" in payload["contents"][0]["parts"][0]["text"]
        assert "Особистий" not in str(payload) and str(api.user1.telegram_id) not in str(payload)
        audio = payload["contents"][0]["parts"][-1]["inlineData"]
        assert audio["mimeType"] == "audio/m4a" and base64.b64decode(audio["data"]) == b"sample"
        result = {"transcript": "Два банани, коктейль і вода", "water_ml": 250, "items": [
            {"name": "Банан", "quantity": 2, "unit": "piece", "meal_type": "breakfast"},
            {"name": "Особистий коктейль", "quantity": 1, "unit": "serving", "meal_type": "lunch"},
        ]}
        return httpx.Response(200, json={"candidates": [{"finishReason": "STOP", "content": {
            "parts": [{"text": json.dumps(result)}]}}]})
    monkeypatch.setattr(httpx.AsyncClient, "post", post)
    def recognize():
        return api.client.post(cloud + "&speech_lang=uk", content=b"sample", headers={"Content-Type": "audio/mp4"}).json()
    result = recognize()
    assert result["provider"] == "gemini" and result["water_ml"] == 250
    assert [(i["grams"], i["calories"], i["meal_type"]) for i in result["items"]] == [
        (240, 214, "breakfast"), (50, 100, "lunch"),
    ]
    api.holder["user"] = api.user2
    assert not recognize()["items"][1]["matched"]


@pytest.mark.parametrize("error", [429, 503, "timeout", "invalid", "blocked"])
def test_gemini_fallback(api, cloud, monkeypatch, error):
    _seed_catalog(api.db)
    async def post(*args, **kwargs):
        if error == "timeout":
            raise httpx.ReadTimeout("timeout")
        if isinstance(error, int):
            return httpx.Response(error)
        if error == "blocked":
            return httpx.Response(200, json={"promptFeedback": {"blockReason": "SAFETY"}})
        return httpx.Response(200, json={"candidates": [{"finishReason": "STOP", "content": {
            "parts": [{"text": '{"transcript":"bad","items":[],"water_ml":-50}'}]}}]})
    monkeypatch.setattr(httpx.AsyncClient, "post", post)
    monkeypatch.setattr("app.api.nutrition.transcribe_audio", lambda *a, **kw: "два банани")
    result = api.client.post(cloud, content=b"voice").json()
    assert result["provider"] == "whisper" and result["items"][0]["grams"] == 240


def test_cloud_budget_uses_whisper_when_redis_cannot_approve(api, cloud, monkeypatch):
    from app.core import rate_limit

    class Unavailable:
        async def check(self, user_id, categories, **kwargs):
            assert user_id == api.user1.id
            return None

    async def unexpected(*args, **kwargs):
        pytest.fail("Cloud budget unavailable")

    monkeypatch.setattr(rate_limit, "get_limiter", lambda: Unavailable())
    monkeypatch.setattr(httpx.AsyncClient, "post", unexpected)
    monkeypatch.setattr("app.api.nutrition.transcribe_audio", lambda *a, **kw: "банан")
    assert api.client.post(cloud, content=b"voice").json()["provider"] == "whisper"


def _seed_catalog(db):
    items = [
        CatalogItem(
            source="builtin",
            source_id="test_cottage_cheese",
            name="Творог 5%",
            name_ru="Творог 5%",
            name_uk="Сир кисломолочний 5%",
            category="Молочные",
            type="ingredient",
            kcal=121,
            protein=17.2,
            carbs=1.8,
            fat=5.0,
            serving_size=100,
        ),
        CatalogItem(
            source="builtin",
            source_id="test_banana",
            name="Банан",
            name_ru="Банан",
            name_uk="Банан",
            category="Фрукты",
            type="ingredient",
            kcal=89,
            protein=1.1,
            carbs=22.8,
            fat=0.3,
            serving_size=120,
        ),
        CatalogItem(
            source="builtin",
            source_id="test_chicken_breast",
            name="Куриная грудка",
            name_ru="Куриная грудка",
            name_uk="Куряча грудка",
            category="Мясо",
            type="ingredient",
            kcal=165,
            protein=31.0,
            carbs=0.0,
            fat=3.6,
            serving_size=100,
        ),
    ]
    for item in items:
        exists = db.query(CatalogItem).filter_by(source_id=item.source_id).first()
        if not exists:
            db.add(item)
    db.commit()
    voice_nutrition.invalidate_catalog_cache()


def test_parse_text_matches_inflections_meal_type_and_water(api):
    _seed_catalog(api.db)
    r = api.client.post(
        "/api/v1/nutrition/parse-text",
        json={"text": "На обед съел 200 г творога, банан и выпил стакан воды", "lang": "ru"},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["meal_type"] == "lunch"
    assert body["water_ml"] == 250
    assert len(body["items"]) == 2
    by_name = {item["name"]: item for item in body["items"]}
    assert "Творог 5%" in by_name
    assert by_name["Творог 5%"]["matched"] is True
    assert by_name["Творог 5%"]["grams"] == 200
    assert by_name["Творог 5%"]["calories"] == 242
    assert "Банан" in by_name
    assert by_name["Банан"]["matched"] is True
    assert by_name["Банан"]["grams"] == 120


def test_parse_text_unmatched_and_kg_units(api):
    _seed_catalog(api.db)
    r = api.client.post(
        "/api/v1/nutrition/parse-text",
        json={"text": "0.2 кг куриной грудки и космосник 50 г", "lang": "ru"},
    )
    assert r.status_code == 200
    items = r.json()["items"]
    assert len(items) == 2
    chicken = next(i for i in items if i["matched"])
    assert chicken["name"] == "Куриная грудка"
    assert chicken["grams"] == 200
    assert chicken["calories"] == 330
    unmatched = next(i for i in items if not i["matched"])
    assert unmatched["grams"] == 50
    assert unmatched["source"] == "unmatched"


def test_parse_text_user_isolation(api):
    _seed_catalog(api.db)
    api.db.add(
        PersonalFood(
            user_id=api.user1.id,
            name="Секретный протеин Альфа",
            kcal=400,
            protein=80,
            carbs=10,
            fat=4,
            serving_size=30,
        )
    )
    api.db.commit()

    api.holder["user"] = api.user1
    r1 = api.client.post(
        "/api/v1/nutrition/parse-text",
        json={"text": "30 г секретный протеин альфа", "lang": "ru"},
    )
    assert r1.status_code == 200
    assert r1.json()["items"][0]["matched"] is True
    assert r1.json()["items"][0]["source"] == "personal"

    api.holder["user"] = api.user2
    r2 = api.client.post(
        "/api/v1/nutrition/parse-text",
        json={"text": "30 г секретный протеин альфа", "lang": "ru"},
    )
    assert r2.status_code == 200
    assert r2.json()["items"][0]["matched"] is False


def test_voice_parse_validation_and_mocked_stt(api, monkeypatch):
    _seed_catalog(api.db)

    # Empty body rejected
    assert api.client.post("/api/v1/nutrition/voice-parse", content=b"").status_code == 400
    # Oversized body rejected
    assert (
        api.client.post("/api/v1/nutrition/voice-parse", content=b"x" * (voice_nutrition.MAX_AUDIO_BYTES + 1)).status_code
        == 413
    )

    # Unconfigured STT_URL returns 503
    monkeypatch.setattr(voice_nutrition, "STT_URL", "")
    assert (
        api.client.post(
            "/api/v1/nutrition/voice-parse",
            content=b"fake-audio",
            headers={"Content-Type": "audio/webm"},
        ).status_code
        == 503
    )

    # Mocked STT transcription parses cleanly
    monkeypatch.setattr(
        "app.api.nutrition.transcribe_audio",
        lambda *_args, **_kwargs: "200 г творога и 300 мл воды",
    )
    r = api.client.post(
        "/api/v1/nutrition/voice-parse?lang=ru",
        content=b"fake-audio",
        headers={"Content-Type": "audio/webm"},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["transcript"] == "200 г творога и 300 мл воды"
    assert body["water_ml"] == 300
    assert body["items"][0]["name"] == "Творог 5%"
    assert body["items"][0]["grams"] == 200


def test_parse_text_exact_user_breakfast_phrase_with_spoken_numbers(api):
    _seed_catalog(api.db)
    r = api.client.post(
        "/api/v1/nutrition/parse-text",
        json={
            "text": "На завтрак съел двести граммов творога, банан и выпил стакан воды",
            "lang": "ru",
        },
    )
    assert r.status_code == 200
    body = r.json()
    assert body["meal_type"] == "breakfast"
    assert body["water_ml"] == 250
    assert len(body["items"]) == 2
    by_name = {item["name"]: item for item in body["items"]}
    assert by_name["Творог 5%"]["matched"] is True
    assert by_name["Творог 5%"]["grams"] == 200
    assert by_name["Творог 5%"]["meal_type"] == "breakfast"
    assert by_name["Банан"]["matched"] is True
    assert by_name["Банан"]["grams"] == 120
    assert by_name["Банан"]["meal_type"] == "breakfast"


def test_parse_text_multi_meal_distribution_and_water(api):
    _seed_catalog(api.db)
    r = api.client.post(
        "/api/v1/nutrition/parse-text",
        json={
            "text": (
                "На завтрак съел двести граммов творога и банан, "
                "на обед сто пятьдесят грамм куриной грудки, "
                "на ужин банан и выпил пол литра воды"
            ),
            "lang": "ru",
        },
    )
    assert r.status_code == 200
    body = r.json()
    assert body["meal_type"] == "breakfast"
    assert body["water_ml"] == 500
    assert [(i["name"], i["grams"], i["meal_type"]) for i in body["items"]] == [
        ("Творог 5%", 200, "breakfast"),
        ("Банан", 120, "breakfast"),
        ("Куриная грудка", 150, "lunch"),
        ("Банан", 120, "dinner"),
    ]


def test_parse_text_trailing_meal_marker(api):
    _seed_catalog(api.db)
    r = api.client.post(
        "/api/v1/nutrition/parse-text",
        json={"text": "200 г творога и банан на ужин", "lang": "ru"},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["meal_type"] == "dinner"
    assert len(body["items"]) == 2
    assert all(item["meal_type"] == "dinner" for item in body["items"])


def test_parse_text_spoken_number_and_water_variants(api):
    _seed_catalog(api.db)
    cases = [
        ("триста миллилитров воды", 300),
        ("полтора литра воды", 1500),
        ("два с половиной стакана воды", 625),
        ("бутылку воды", 500),
        ("полстакана воды", 125),
        ("воды 300 мл", 300),
        ("стакан молока", 0),
    ]
    for phrase, expected_water in cases:
        r = api.client.post("/api/v1/nutrition/parse-text", json={"text": phrase, "lang": "ru"})
        assert r.status_code == 200, phrase
        assert r.json()["water_ml"] == expected_water, phrase

    half_kg = api.client.post(
        "/api/v1/nutrition/parse-text",
        json={"text": "полкило куриной грудки", "lang": "ru"},
    )
    assert half_kg.status_code == 200
    assert half_kg.json()["items"][0]["name"] == "Куриная грудка"
    assert half_kg.json()["items"][0]["grams"] == 500

    uk = api.client.post(
        "/api/v1/nutrition/parse-text",
        json={"text": "На сніданок з'їв двісті грамів сиру і випив півлітра води", "lang": "uk"},
    )
    assert uk.status_code == 200
    uk_body = uk.json()
    assert uk_body["meal_type"] == "breakfast"
    assert uk_body["water_ml"] == 500
    assert uk_body["items"][0]["name"] == "Сир кисломолочний 5%"
    assert uk_body["items"][0]["grams"] == 200
    assert uk_body["items"][0]["meal_type"] == "breakfast"


def test_parse_text_fat_percentage_after_comma_keeps_single_item(api):
    _seed_catalog(api.db)
    api.db.add_all([
        PersonalFood(
            user_id=api.user1.id,
            name="Творог 9%",
            kcal=160,
            protein=18,
            carbs=3,
            fat=8.5,
            serving_size=100,
        ),
        PersonalFood(
            user_id=api.user1.id,
            name="Творог 0% жира",
            kcal=71,
            protein=16,
            carbs=1.8,
            fat=0.1,
            serving_size=100,
        ),
    ])
    api.db.commit()
    api.holder["user"] = api.user1

    r = api.client.post(
        "/api/v1/nutrition/parse-text",
        json={"text": "200 грамм творога, 0 жира и банан.", "lang": "ru"},
    )
    assert r.status_code == 200
    items = r.json()["items"]
    assert [(i["name"], i["grams"]) for i in items] == [
        ("Творог 0% жира", 200),
        ("Банан", 120),
    ]

    r_word = api.client.post(
        "/api/v1/nutrition/parse-text",
        json={"text": "200 грамм творога, ноль жира и банан.", "lang": "ru"},
    )
    assert r_word.status_code == 200
    assert [(i["name"], i["grams"]) for i in r_word.json()["items"]] == [
        ("Творог 0% жира", 200),
        ("Банан", 120),
    ]

    for trailing in ("200 грамм творога, 0%.", "200 грамм творога, 0%"):
        r_pct = api.client.post(
            "/api/v1/nutrition/parse-text",
            json={"text": trailing, "lang": "ru"},
        )
        assert r_pct.status_code == 200
        assert [(i["name"], i["grams"]) for i in r_pct.json()["items"]] == [
            ("Творог 0% жира", 200),
        ]

    api.db.add(
        PersonalFood(
            user_id=api.user1.id,
            name="Молоко 2.5%",
            kcal=52,
            protein=2.8,
            carbs=4.7,
            fat=2.5,
            serving_size=100,
        )
    )
    api.db.commit()

    r_dec = api.client.post(
        "/api/v1/nutrition/parse-text",
        json={"text": "200 мл молока, 2,5% жира и банан", "lang": "ru"},
    )
    assert r_dec.status_code == 200
    assert [(i["name"], i["grams"]) for i in r_dec.json()["items"]] == [
        ("Молоко 2.5%", 200),
        ("Банан", 120),
    ]
