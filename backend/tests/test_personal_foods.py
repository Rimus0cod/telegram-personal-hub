"""Personal foods: user-scoped products with owner-supplied nutrients."""

import uuid

from app.models.models import PersonalFood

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
