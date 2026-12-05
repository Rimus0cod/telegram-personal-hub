"""Diary nutrient snapshots: unknown (NULL) must never become a known zero."""

from app.models.models import MealEntry

PREFIX = "/api/v1"


def _meal(**overrides):
    data = {
        "day": "2026-02-01",
        "meal_type": "lunch",
        "name": "Test meal",
        "calories": 400,
        "serving_grams": 100,
    }
    data.update(overrides)
    return data


def _add(api, **overrides):
    response = api.client.post(f"{PREFIX}/nutrition", json=_meal(**overrides))
    assert response.status_code == 201, response.text
    return response.json()


def test_meal_preserves_unknown_macros(api):
    body = _add(api, protein=None, carbs=10, fat=None)
    assert body["protein"] is None
    assert body["carbs"] == 10
    assert body["fat"] is None

    listed = api.client.get(
        f"{PREFIX}/nutrition", params={"from": "2026-02-01", "to": "2026-02-01"}
    ).json()
    entry = next(item for item in listed if item["id"] == body["id"])
    assert entry["protein"] is None and entry["carbs"] == 10 and entry["fat"] is None

    api.db.expire_all()
    row = api.db.get(MealEntry, body["id"])
    assert row.protein is None and row.fat is None
    assert row.base_protein is None and row.base_fat is None


def test_meal_preserves_all_unknown_macros(api):
    body = _add(api, protein=None, carbs=None, fat=None)
    assert body["protein"] is None and body["carbs"] is None and body["fat"] is None


def test_meal_preserves_explicit_zero(api):
    body = _add(api, protein=0, carbs=0, fat=0)
    assert body["protein"] == 0 and body["carbs"] == 0 and body["fat"] == 0


def test_portion_scaling_keeps_unknown_macros_unknown(api):
    body = _add(api, protein=None, carbs=20, fat=None, serving_grams=100)
    response = api.client.patch(
        f"{PREFIX}/nutrition/{body['id']}", json={"serving_grams": 200}
    )
    assert response.status_code == 200, response.text
    updated = response.json()
    assert updated["protein"] is None
    assert updated["fat"] is None
    assert updated["carbs"] == 40
    assert updated["calories"] == 800


def test_saved_recipe_preserves_unknown_macros(api):
    payload = {
        "name": "Mixed recipe",
        "meal_type": "lunch",
        "ingredients": [
            {"name": "Known", "kcal": 200, "p": 10, "c": 20, "f": 5, "grams": 100},
            {"name": "Unknown protein", "kcal": 100, "p": None, "c": 10, "f": None, "grams": 50},
        ],
    }
    created = api.client.post(f"{PREFIX}/nutrition/recipes", json=payload)
    assert created.status_code == 201, created.text

    recipes = api.client.get(f"{PREFIX}/nutrition/recipes").json()
    recipe = next(item for item in recipes if item["name"] == "Mixed recipe")
    unknown = next(i for i in recipe["ingredients"] if i["name"] == "Unknown protein")
    assert unknown["p"] is None and unknown["f"] is None and unknown["c"] == 10


def test_diary_list_returns_mixed_known_and_unknown(api):
    known = _add(api, name="Known", protein=10, carbs=20, fat=5)
    unknown = _add(api, name="Unknown", protein=None, carbs=None, fat=None)

    listed = api.client.get(
        f"{PREFIX}/nutrition", params={"from": "2026-02-01", "to": "2026-02-01"}
    ).json()
    by_id = {item["id"]: item for item in listed}
    assert by_id[known["id"]]["protein"] == 10
    assert by_id[unknown["id"]]["protein"] is None
