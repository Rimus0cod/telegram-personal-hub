"""Tests for Open Food Facts language, script, and quality filtering."""

from app.services.off_filter import filter_off_products


def test_filter_off_products_blocks_foreign_and_non_european_scripts_for_ru():
    raw = [
        # Valid Cyrillic RU
        {
            "code": "460000000001",
            "product_name_ru": "Йогурт греческий",
            "brands": "Teos",
            "nutriments": {"energy-kcal_100g": 67},
            "countries_tags": ["en:russia"],
        },
        # Valid UA Latin brand sold locally
        {
            "code": "5449000000996",
            "product_name": "Coca-Cola Zero",
            "brands": "Coca-Cola",
            "nutriments": {"energy-kcal_100g": 0},
            "countries_tags": ["en:ukraine"],
        },
        # Foreign French product -> reject
        {
            "code": "3017620422003",
            "product_name": "Yaourt nature sucré à la vanille",
            "brands": "Danone",
            "nutriments": {"energy-kcal_100g": 95},
            "countries_tags": ["en:france"],
        },
        # Foreign Polish product with diacritics even if local tag -> reject
        {
            "code": "590000000001",
            "product_name": "Jogurt naturalny gęsty",
            "brands": "Mlekovita",
            "nutriments": {"energy-kcal_100g": 62},
            "countries_tags": ["en:ukraine", "en:poland"],
        },
        # Arabic script -> reject
        {
            "code": "628000000001",
            "product_name": "زبادي طبيعي",
            "brands": "Almarai",
            "nutriments": {"energy-kcal_100g": 60},
            "countries_tags": ["en:saudi-arabia"],
        },
        # Japanese script -> reject
        {
            "code": "490000000001",
            "product_name": "ヨーグルト",
            "brands": "Meiji",
            "nutriments": {"energy-kcal_100g": 62},
            "countries_tags": ["en:japan"],
        },
        # Missing kcal -> reject
        {
            "code": "482000000002",
            "product_name_ru": "Кефир без калорий",
            "brands": "Галичина",
            "nutriments": {"proteins_100g": 3.0},
            "countries_tags": ["en:ukraine"],
        },
    ]

    result = filter_off_products(raw, language="ru", limit=20)
    codes = [item["code"] for item in result]
    assert codes == ["460000000001", "5449000000996"]
    assert result[0]["product_name_ru"] == "Йогурт греческий"
    assert result[1]["product_name_ru"] == "Coca-Cola Zero"


def test_filter_off_products_prefers_ukrainian_and_deduplicates():
    raw = [
        {
            "code": "482000000010",
            "product_name": "Yoghurt",
            "product_name_ru": "Йогурт классический",
            "product_name_uk": "Йогурт класичний",
            "brands": "Галичина",
            "nutriments": {"energy_100g": 260},
            "countries_tags": ["en:ukraine"],
        },
        {
            "code": "482000000011",
            "product_name_uk": "Йогурт класичний",
            "brands": "Галичина",
            "nutriments": {"energy-kcal_100g": 62},
            "countries_tags": ["en:ukraine"],
        },
    ]

    result = filter_off_products(raw, language="uk", limit=20)
    assert len(result) == 1
    assert result[0]["product_name"] == "Йогурт класичний"
    assert result[0]["product_name_ru"] == "Йогурт класичний"


def test_catalog_search_endpoint_filters_off_results(api, monkeypatch):
    class _FakeResponse:
        def raise_for_status(self):
            return None

        def json(self):
            return {
                "products": [
                    {
                        "code": "482000000099",
                        "product_name_ru": "Творог 5%",
                        "brands": "Яготинське",
                        "nutriments": {"energy-kcal_100g": 121},
                        "countries_tags": ["en:ukraine"],
                    },
                    {
                        "code": "3017620422999",
                        "product_name": "Fromage blanc crémeux",
                        "brands": "Président",
                        "nutriments": {"energy-kcal_100g": 115},
                        "countries_tags": ["en:france"],
                    },
                ]
            }

    captured = {}

    def _fake_get(url, params=None, headers=None, timeout=None):
        captured["params"] = params
        return _FakeResponse()

    monkeypatch.setattr("app.api.nutrition.httpx.get", _fake_get)
    response = api.client.get("/api/v1/nutrition/catalog-search?q=творог&lang=ru")
    assert response.status_code == 200
    assert captured["params"]["lc"] == "ru"
    assert captured["params"]["page_size"] == 40
    body = response.json()
    assert len(body) == 1
    assert body[0]["code"] == "482000000099"
    assert body[0]["source"] == "openfoodfacts"
