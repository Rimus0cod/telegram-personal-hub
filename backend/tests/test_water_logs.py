"""Tests for daily water tracking endpoints and water_target_ml preference."""
from datetime import date, datetime, timedelta, timezone


def _today() -> str:
    return datetime.now(timezone.utc).date().isoformat()


def test_water_crud_and_clamping(api):
    day = _today()
    r = api.client.get("/api/v1/progress/water")
    assert r.status_code == 200
    assert r.json() == []

    r = api.client.post(f"/api/v1/progress/water/{day}/add", json={"delta_ml": 250})
    assert r.status_code == 200
    assert r.json() == {"day": day, "ml": 250}

    r = api.client.post(f"/api/v1/progress/water/{day}/add", json={"delta_ml": 500})
    assert r.status_code == 200
    assert r.json() == {"day": day, "ml": 750}

    # Negative delta clamps at 0
    r = api.client.post(f"/api/v1/progress/water/{day}/add", json={"delta_ml": -2000})
    assert r.status_code == 200
    assert r.json() == {"day": day, "ml": 0}

    # PUT sets exact amount and upper clamping works via add
    r = api.client.put(f"/api/v1/progress/water/{day}", json={"ml": 19000})
    assert r.status_code == 200
    assert r.json() == {"day": day, "ml": 19000}

    r = api.client.post(f"/api/v1/progress/water/{day}/add", json={"delta_ml": 3000})
    assert r.status_code == 200
    assert r.json() == {"day": day, "ml": 20000}

    r = api.client.get("/api/v1/progress/water")
    assert r.status_code == 200
    assert r.json() == [{"day": day, "ml": 20000}]


def test_water_validation_and_future_date(api):
    future = (datetime.now(timezone.utc) + timedelta(days=5)).date().isoformat()
    assert api.client.put(f"/api/v1/progress/water/{future}", json={"ml": 250}).status_code == 422
    assert api.client.post(f"/api/v1/progress/water/{future}/add", json={"delta_ml": 250}).status_code == 422

    too_old = date(1899, 12, 31).isoformat()
    assert api.client.put(f"/api/v1/progress/water/{too_old}", json={"ml": 250}).status_code == 422

    day = _today()
    assert api.client.put(f"/api/v1/progress/water/{day}", json={"ml": -1}).status_code == 422
    assert api.client.put(f"/api/v1/progress/water/{day}", json={"ml": 25000}).status_code == 422
    assert api.client.post(f"/api/v1/progress/water/{day}/add", json={"delta_ml": 6000}).status_code == 422


def test_water_isolation_between_users(api):
    day = _today()
    api.holder["user"] = api.user1
    assert api.client.put(f"/api/v1/progress/water/{day}", json={"ml": 1500}).status_code == 200

    api.holder["user"] = api.user2
    assert api.client.get("/api/v1/progress/water").json() == []
    assert api.client.post(f"/api/v1/progress/water/{day}/add", json={"delta_ml": 200}).json() == {
        "day": day,
        "ml": 200,
    }

    api.holder["user"] = api.user1
    assert api.client.get("/api/v1/progress/water").json() == [{"day": day, "ml": 1500}]


def test_water_target_preference(api):
    r = api.client.get("/api/v1/auth/me")
    assert r.status_code == 200
    assert r.json()["water_target_ml"] == 2200

    r = api.client.patch(
        "/api/v1/auth/preferences",
        json={
            "calorie_target": 2100,
            "protein_target": 150,
            "carbs_target": 220,
            "fat_target": 68,
            "water_target_ml": 2800,
        },
    )
    assert r.status_code == 200
    assert r.json()["water_target_ml"] == 2800

    # Omitting water_target_ml preserves the existing value
    r = api.client.patch(
        "/api/v1/auth/preferences",
        json={
            "calorie_target": 2000,
            "protein_target": 140,
            "carbs_target": 210,
            "fat_target": 65,
        },
    )
    assert r.status_code == 200
    assert r.json()["water_target_ml"] == 2800

    # Out-of-range water_target_ml rejected
    r = api.client.patch(
        "/api/v1/auth/preferences",
        json={"calorie_target": 2000, "water_target_ml": 200},
    )
    assert r.status_code == 422
