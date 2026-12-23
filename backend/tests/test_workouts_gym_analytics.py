"""Tests for Gym Mode reorder/replace, exercise history, and single-meal copy."""
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from app.models.models import (
    Exercise,
    MealEntry,
    WorkoutSession,
    WorkoutSessionExercise,
    WorkoutSessionSet,
)


def _create_exercise(db, user_id: int | None, name: str) -> Exercise:
    ex = Exercise(user_id=user_id, name=name, is_system=user_id is None)
    db.add(ex)
    db.commit()
    db.refresh(ex)
    return ex


def test_copy_single_meal_type_and_isolation(api):
    source_day = "2026-12-22"
    target_day = "2026-12-23"

    db = api.Session()
    try:
        db.add_all([
            MealEntry(
                user_id=api.user1.id, day=source_day, meal_type="breakfast",
                name="Oats", calories=350, protein=12.0, carbs=58.0, fat=7.0,
            ),
            MealEntry(
                user_id=api.user1.id, day=source_day, meal_type="lunch",
                name="Chicken", calories=500, protein=50.0, carbs=20.0, fat=15.0,
            ),
            MealEntry(
                user_id=api.user2.id, day=source_day, meal_type="breakfast",
                name="Other user breakfast", calories=999, protein=1.0, carbs=1.0, fat=1.0,
            ),
        ])
        db.commit()
    finally:
        db.close()

    api.holder["user"] = api.user1
    r = api.client.post(
        "/api/v1/nutrition/copy-day",
        json={"source_day": source_day, "target_day": target_day, "meal_type": "breakfast"},
    )
    assert r.status_code == 201
    assert r.json() == {"copied": 1, "day": target_day}

    empty = api.client.post(
        "/api/v1/nutrition/copy-day",
        json={"source_day": source_day, "target_day": target_day, "meal_type": "dinner"},
    )
    assert empty.status_code == 404

    db = api.Session()
    try:
        u1_copied = db.query(MealEntry).filter_by(user_id=api.user1.id, day=target_day).all()
        u2_copied = db.query(MealEntry).filter_by(user_id=api.user2.id, day=target_day).all()
        assert [(m.meal_type, m.name, m.calories) for m in u1_copied] == [("breakfast", "Oats", 350)]
        assert u2_copied == []
    finally:
        db.close()


def test_reorder_and_replace_session_exercises(api):
    db = api.Session()
    try:
        ex_a = _create_exercise(db, api.user1.id, "Bench Press")
        ex_b = _create_exercise(db, api.user1.id, "Overhead Press")
        ex_c = _create_exercise(db, api.user1.id, "Incline Dumbbell Press")
    finally:
        db.close()

    api.holder["user"] = api.user1
    sess = api.client.post("/api/v1/workouts/sessions", json={"client_id": str(uuid4()), "name": "Push"})
    assert sess.status_code == 201
    session_id = sess.json()["id"]

    add1 = api.client.post(
        f"/api/v1/workouts/sessions/{session_id}/exercises",
        json={"operation_key": str(uuid4()), "exercise_id": ex_a.id},
    )
    add2 = api.client.post(
        f"/api/v1/workouts/sessions/{session_id}/exercises",
        json={"operation_key": str(uuid4()), "exercise_id": ex_b.id},
    )
    assert add1.status_code == 201 and add2.status_code == 201
    se1_id = add1.json()["id"]
    se2_id = add2.json()["id"]

    # Add a set to se1 to verify replacing preserves sets.
    s1 = api.client.post(
        f"/api/v1/workouts/sessions/{session_id}/exercises/{se1_id}/sets",
        json={"operation_key": str(uuid4()), "set_type": "working", "target_reps_min": 8, "target_reps_max": 10},
    )
    assert s1.status_code == 201

    # Reject mismatched IDs
    bad = api.client.post(
        f"/api/v1/workouts/sessions/{session_id}/exercises/reorder",
        json={"exercise_ids": [se1_id]},
    )
    assert bad.status_code == 422

    # Reject other user
    api.holder["user"] = api.user2
    forbidden = api.client.post(
        f"/api/v1/workouts/sessions/{session_id}/exercises/reorder",
        json={"exercise_ids": [se2_id, se1_id]},
    )
    assert forbidden.status_code == 404

    # Reorder se2 before se1
    api.holder["user"] = api.user1
    reordered = api.client.post(
        f"/api/v1/workouts/sessions/{session_id}/exercises/reorder",
        json={"exercise_ids": [se2_id, se1_id]},
    )
    assert reordered.status_code == 200
    order = [(ex["id"], ex["sort_order"]) for ex in reordered.json()["exercises"]]
    assert order == [(se2_id, 0), (se1_id, 1)]

    # Replace se1 with catalog exercise C
    replaced = api.client.patch(
        f"/api/v1/workouts/sessions/{session_id}/exercises/{se1_id}",
        json={"exercise_id": ex_c.id},
    )
    assert replaced.status_code == 200
    body = replaced.json()
    assert body["source_exercise_id"] == ex_c.id
    assert body["exercise_name"] == "Incline Dumbbell Press"
    assert len(body["sets"]) == 1

    # Replace se2 with custom exercise (clearing exercise_id without name fails with 422)
    bad_custom = api.client.patch(
        f"/api/v1/workouts/sessions/{session_id}/exercises/{se2_id}",
        json={"exercise_id": None},
    )
    assert bad_custom.status_code == 422

    custom = api.client.patch(
        f"/api/v1/workouts/sessions/{session_id}/exercises/{se2_id}",
        json={"exercise_id": None, "name": "Machine Chest Press"},
    )
    assert custom.status_code == 200
    assert custom.json()["source_exercise_id"] is None
    assert custom.json()["exercise_name"] == "Machine Chest Press"


def test_exercise_history_chronological_excludes_warmup_and_isolates(api):
    base_time = datetime.now(timezone.utc) - timedelta(days=10)
    db = api.Session()
    try:
        ex = _create_exercise(db, api.user1.id, "Back Squat")

        def seed_session(user_id: int, name: str, status: str, offset_days: int, sets_spec: list[tuple]):
            finished = base_time + timedelta(days=offset_days) if status == "completed" else None
            sess = WorkoutSession(
                user_id=user_id,
                name=name,
                status=status,
                started_at=base_time + timedelta(days=offset_days) - timedelta(hours=1),
                finished_at=finished,
                duration_seconds=3600 if status == "completed" else None,
            )
            db.add(sess)
            db.flush()
            se = WorkoutSessionExercise(
                session_id=sess.id,
                source_exercise_id=ex.id,
                exercise_name_snapshot=ex.name,
                sort_order=0,
            )
            db.add(se)
            db.flush()
            for idx, (set_type, weight, reps, completed) in enumerate(sets_spec, start=1):
                db.add(
                    WorkoutSessionSet(
                        session_exercise_id=se.id,
                        set_number=idx,
                        set_type=set_type,
                        target_reps_min=5,
                        target_reps_max=8,
                        actual_weight=weight,
                        actual_reps=reps,
                        completed=completed,
                    )
                )
            return sess.id

        s1 = seed_session(
            api.user1.id, "Day 1", "completed", 0,
            [("warmup", 40.0, 10, True), ("working", 80.0, 5, True), ("working", 90.0, 5, True)],
        )
        s2 = seed_session(
            api.user1.id, "Day 2", "completed", 5,
            [("working", 100.0, 6, True), ("working", 110.0, 5, False)],  # uncompleted ignored
        )
        # In-progress and other-user sessions must not appear
        seed_session(api.user1.id, "Active", "in_progress", 6, [("working", 200.0, 5, True)])
        seed_session(api.user2.id, "Other", "completed", 7, [("working", 300.0, 5, True)])
        db.commit()
    finally:
        db.close()

    api.holder["user"] = api.user1
    r = api.client.get(f"/api/v1/workouts/exercises/{ex.id}/history")
    assert r.status_code == 200
    body = r.json()
    assert body["exercise_id"] == ex.id
    assert [p["session_id"] for p in body["points"]] == [s1, s2]

    p1, p2 = body["points"]
    assert p1["max_weight"] == 90.0
    assert p1["best_reps"] == 5
    assert p1["working_sets"] == 2
    assert p1["estimated_1rm"] == round(90.0 * (1 + 5 / 30.0), 1)
    assert p1["total_volume"] == 850.0

    assert p2["max_weight"] == 100.0
    assert p2["best_reps"] == 6
    assert p2["working_sets"] == 1
    assert p2["estimated_1rm"] == round(100.0 * (1 + 6 / 30.0), 1)
