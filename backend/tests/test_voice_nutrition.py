"""Tests for local voice/text nutrition parsing and user isolation."""

from app.models.models import CatalogItem, PersonalFood
from app.services import voice_nutrition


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
