"""Personal foods: user-scoped products with owner-supplied nutrients."""

import uuid

import pytest

from app.models.models import MealEntry, PersonalFood

PREFIX = "/api/v1"


def _barcode():
    return str(800_000_000_000 + uuid.uuid4().int % 100_000_000_000)


def _payload(name="My protein bar", barcode=None, **overrides):
    data = {
        "name": name,
        "brand": "Me",
        "kcal": 400,
        "protein": 30,
        "carbs": 40,
        "fat": 12,
    }
    if barcode is not None:
        data["barcode"] = barcode
    data.update(overrides)
    return data


def test_personal_food_crud_and_barcode_lookup(api):
    barcode = _barcode()
    created = api.client.post(
        f"{PREFIX}/nutrition/personal-foods", json=_payload(barcode=barcode)
    )
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["source"] == "personal"
    assert body["barcode"] == barcode
    assert body["kcal"] == 400

    listed = api.client.get(f"{PREFIX}/nutrition/personal-foods").json()
    assert any(item["barcode"] == barcode for item in listed)

    lookup = api.client.get(f"{PREFIX}/nutrition/catalog/{barcode}")
    assert lookup.status_code == 200, lookup.text
    assert lookup.json()["source"] == "personal"
    assert lookup.json()["product"]["product_name"] == "My protein bar"

    updated = api.client.patch(
        f"{PREFIX}/nutrition/personal-foods/{body['id'].split(':')[1]}",
        json={"kcal": 380, "protein": 28},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["kcal"] == 380
    assert updated.json()["protein"] == 28

    deleted = api.client.delete(
        f"{PREFIX}/nutrition/personal-foods/{body['id'].split(':')[1]}"
    )
    assert deleted.status_code == 204
    assert api.db.query(PersonalFood).filter_by(barcode=barcode).count() == 0


def test_personal_food_is_private_to_the_owner(api):
    barcode = _barcode()
    created = api.client.post(
        f"{PREFIX}/nutrition/personal-foods", json=_payload(barcode=barcode)
    )
    assert created.status_code == 201, created.text
    food_id = created.json()["id"].split(":")[1]

    # The other account cannot list, read, patch or delete it.
    api.holder["user"] = api.user2
    assert all(item["barcode"] != barcode for item in
               api.client.get(f"{PREFIX}/nutrition/personal-foods").json())
    assert api.client.patch(
        f"{PREFIX}/nutrition/personal-foods/{food_id}", json={"kcal": 1}
    ).status_code == 404
    assert api.client.delete(
        f"{PREFIX}/nutrition/personal-foods/{food_id}"
    ).status_code == 404

    # It never leaks into the shared catalog listing.
    shared = api.client.get(f"{PREFIX}/nutrition/catalog-items").json()
    assert all(item["barcode"] != barcode for item in shared["items"])


def test_personal_food_same_barcode_upserts_without_duplicates(api):
    barcode = _barcode()
    first = api.client.post(
        f"{PREFIX}/nutrition/personal-foods", json=_payload(barcode=barcode)
    )
    assert first.status_code == 201, first.text

    second = api.client.post(
        f"{PREFIX}/nutrition/personal-foods",
        json=_payload(name="Updated bar", barcode=barcode),
    )
    assert second.status_code == 201, second.text
    assert second.json()["name"] == "Updated bar"
    assert api.db.query(PersonalFood).filter_by(barcode=barcode).count() == 1


def test_personal_food_without_barcode_can_be_created_repeatedly(api):
    first = api.client.post(
        f"{PREFIX}/nutrition/personal-foods", json=_payload(name="Custom food")
    )
    assert first.status_code == 201, first.text
    second = api.client.post(
        f"{PREFIX}/nutrition/personal-foods", json=_payload(name="Custom food")
    )
    assert second.status_code == 201, second.text
    assert api.db.query(PersonalFood).filter_by(user_id=api.user1.id).count() == 2


def test_personal_food_rejects_invalid_macros(api):
    bad = api.client.post(
        f"{PREFIX}/nutrition/personal-foods",
        json=_payload(name="Bad", kcal=-1),
    )
    assert bad.status_code == 422


def test_personal_food_nullable_macros_stay_null(api):
    created = api.client.post(
        f"{PREFIX}/nutrition/personal-foods",
        json={"name": "Only kcal", "kcal": 120,
              "protein": None, "carbs": None, "fat": None},
    )
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["kcal"] == 120
    assert body["protein"] is None
    assert body["carbs"] is None
    assert body["fat"] is None

    api.db.expire_all()
    row = api.db.get(PersonalFood, int(body["id"].split(":")[1]))
    assert row.protein is None and row.carbs is None and row.fat is None


def test_personal_food_accepts_explicit_zero(api):
    created = api.client.post(
        f"{PREFIX}/nutrition/personal-foods",
        json={"name": "Zero", "kcal": 0, "protein": 0, "carbs": 0, "fat": 0},
    )
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["kcal"] == 0 and body["protein"] == 0
    assert body["carbs"] == 0 and body["fat"] == 0


@pytest.mark.parametrize("field,value", [
    ("kcal", None),
    ("kcal", "abc"),
    ("kcal", "NaN"),
    ("kcal", "Infinity"),
    ("kcal", -1),
    ("protein", "abc"),
    ("protein", "NaN"),
    ("protein", -1),
])
def test_personal_food_rejects_malformed_nutrients(api, field, value):
    payload = {"name": "Bad", "kcal": 100}
    payload[field] = value
    response = api.client.post(f"{PREFIX}/nutrition/personal-foods", json=payload)
    assert response.status_code == 422, response.text


def test_personal_food_barcode_not_visible_to_other_users(api, monkeypatch):
    barcode = _barcode()
    created = api.client.post(
        f"{PREFIX}/nutrition/personal-foods", json=_payload(barcode=barcode)
    )
    assert created.status_code == 201, created.text

    class MissingResponse:
        is_error = False

        def raise_for_status(self):
            return None

        def json(self):
            return {"status": 0}

    import app.api.nutrition as nutrition_api

    monkeypatch.setattr(nutrition_api.httpx, "get", lambda *a, **k: MissingResponse())

    api.holder["user"] = api.user2
    lookup = api.client.get(f"{PREFIX}/nutrition/catalog/{barcode}")
    assert lookup.status_code == 200, lookup.text
    assert lookup.json()["source"] != "personal"

    api.holder["user"] = api.user1
    own = api.client.get(f"{PREFIX}/nutrition/catalog/{barcode}")
    assert own.json()["source"] == "personal"


def test_personal_food_not_in_shared_search(api):
    barcode = _barcode()
    created = api.client.post(
        f"{PREFIX}/nutrition/personal-foods",
        json=_payload(name="Secret private bar", barcode=barcode),
    )
    assert created.status_code == 201, created.text

    response = api.client.get(
        f"{PREFIX}/nutrition/catalog/search", params={"q": "Secret private bar"}
    )
    assert response.status_code == 200, response.text
    assert all(item["source"] != "personal" for item in response.json()["items"])


def test_diary_snapshot_unchanged_after_personal_food_update(api):
    created = api.client.post(
        f"{PREFIX}/nutrition/personal-foods", json=_payload()
    )
    food_id = created.json()["id"].split(":")[1]

    meal = api.client.post(f"{PREFIX}/nutrition", json={
        "day": "2026-01-01", "meal_type": "lunch", "name": "My protein bar",
        "calories": 400, "protein": 30, "carbs": 40, "fat": 12, "serving_grams": 100,
    })
    assert meal.status_code == 201, meal.text
    meal_id = meal.json()["id"]

    api.client.patch(
        f"{PREFIX}/nutrition/personal-foods/{food_id}", json={"kcal": 300, "protein": 20}
    )

    api.db.expire_all()
    row = api.db.get(MealEntry, meal_id)
    assert row.calories == 400
    assert row.protein == 30
    assert row.carbs == 40
    assert row.fat == 12


def test_personal_food_update_can_clear_macros_to_null(api):
    created = api.client.post(
        f"{PREFIX}/nutrition/personal-foods", json=_payload()
    )
    food_id = created.json()["id"].split(":")[1]

    updated = api.client.patch(
        f"{PREFIX}/nutrition/personal-foods/{food_id}",
        json={"protein": None, "carbs": None},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["protein"] is None
    assert updated.json()["carbs"] is None
    assert updated.json()["fat"] == 12
