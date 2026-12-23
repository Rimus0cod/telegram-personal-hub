"""Tests for GET /progress/nutrition and GET /progress/streak endpoints."""
from datetime import datetime, timedelta, timezone

from app.models.models import BodyWeight, MealEntry, WaterLog, WorkoutSession


def _utc_today():
    return datetime.now(timezone.utc).date()


def test_progress_nutrition_aggregates_nullable_macros_and_isolates_users(api):
    today = _utc_today()
    yesterday = today - timedelta(days=1)
    old_day = today - timedelta(days=40)

    db = api.Session()
    try:
        db.add_all([
            MealEntry(
                user_id=api.user1.id, day=today.isoformat(), meal_type="breakfast",
                name="Oats", calories=350, protein=12.4, carbs=58.2, fat=7.1,
            ),
            MealEntry(
                user_id=api.user1.id, day=today.isoformat(), meal_type="lunch",
                name="Mystery dish", calories=400, protein=None, carbs=40.0, fat=15.0,
            ),
            MealEntry(
                user_id=api.user1.id, day=yesterday.isoformat(), meal_type="dinner",
                name="Apple", calories=100, protein=None, carbs=None, fat=None,
            ),
            MealEntry(
                user_id=api.user1.id, day=old_day.isoformat(), meal_type="snack",
                name="Old meal", calories=500, protein=20.0, carbs=50.0, fat=20.0,
            ),
            MealEntry(
                user_id=api.user2.id, day=today.isoformat(), meal_type="lunch",
                name="Other user meal", calories=999, protein=50.0, carbs=50.0, fat=50.0,
            ),
        ])
        db.commit()
    finally:
        db.close()

    api.holder["user"] = api.user1
    r = api.client.get("/api/v1/progress/nutrition")
    assert r.status_code == 200
    assert r.json() == [
        {
            "day": today.isoformat(),
            "calories": 750,
            "protein": 12.4,
            "carbs": 98.2,
            "fat": 22.1,
            "partial_macros": True,
        },
        {
            "day": yesterday.isoformat(),
            "calories": 100,
            "protein": None,
            "carbs": None,
            "fat": None,
            "partial_macros": True,
        },
    ]

    api.holder["user"] = api.user2
    r2 = api.client.get("/api/v1/progress/nutrition")
    assert r2.status_code == 200
    assert r2.json() == [
        {
            "day": today.isoformat(),
            "calories": 999,
            "protein": 50.0,
            "carbs": 50.0,
            "fat": 50.0,
            "partial_macros": False,
        }
    ]


def test_progress_streak_counts_multi_source_and_handles_today_yesterday_gap(api):
    today = _utc_today()
    d = lambda offset: (today - timedelta(days=offset)).isoformat()

    db = api.Session()
    try:
        # User 1: active today (meal), -1 (water), -2 (weight), -3 (workout) => current 4, best 4
        # Earlier isolated run: -10..-14 (5 days) => best 5
        db.add_all([
            MealEntry(
                user_id=api.user1.id, day=d(0), meal_type="breakfast",
                name="Eggs", calories=200, protein=14.0, carbs=1.0, fat=14.0,
            ),
            WaterLog(user_id=api.user1.id, day=d(1), ml=500),
            BodyWeight(user_id=api.user1.id, day=d(2), grams=74000),
            WorkoutSession(
                user_id=api.user1.id,
                name="Leg day",
                status="completed",
                started_at=datetime.combine(today - timedelta(days=3), datetime.min.time(), tzinfo=timezone.utc),
                finished_at=datetime.combine(today - timedelta(days=3), datetime.min.time(), tzinfo=timezone.utc) + timedelta(hours=1),
                duration_seconds=3600,
            ),
            # Historical 5-day run
            *[WaterLog(user_id=api.user1.id, day=d(offset), ml=250) for offset in range(10, 15)],
            # User 2: active yesterday and -2, NOT today => current 2, active_today False
            WaterLog(user_id=api.user2.id, day=d(1), ml=300),
            WaterLog(user_id=api.user2.id, day=d(2), ml=300),
        ])
        db.commit()
    finally:
        db.close()

    api.holder["user"] = api.user1
    r1 = api.client.get(f"/api/v1/progress/streak?day={d(0)}")
    assert r1.status_code == 200
    assert r1.json() == {"current_streak": 4, "best_streak": 5, "active_today": True}

    api.holder["user"] = api.user2
    r2 = api.client.get(f"/api/v1/progress/streak?day={d(0)}")
    assert r2.status_code == 200
    assert r2.json() == {"current_streak": 2, "best_streak": 2, "active_today": False}

    # Zero water log does not extend streak
    db = api.Session()
    try:
        db.add(WaterLog(user_id=api.user2.id, day=d(0), ml=0))
        db.commit()
    finally:
        db.close()
    r4 = api.client.get(f"/api/v1/progress/streak?day={d(0)}")
    assert r4.status_code == 200
    assert r4.json() == {"current_streak": 2, "best_streak": 2, "active_today": False}


def test_progress_streak_resets_when_gap_exceeds_one_day(api):
    today = _utc_today()
    d = lambda offset: (today - timedelta(days=offset)).isoformat()

    db = api.Session()
    try:
        db.add_all([
            WaterLog(user_id=api.user1.id, day=d(3), ml=400),
            WaterLog(user_id=api.user1.id, day=d(4), ml=400),
        ])
        db.commit()
    finally:
        db.close()

    api.holder["user"] = api.user1
    r = api.client.get(f"/api/v1/progress/streak?day={d(0)}")
    assert r.status_code == 200
    assert r.json() == {"current_streak": 0, "best_streak": 2, "active_today": False}
