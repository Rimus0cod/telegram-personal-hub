"""Workout 1.0.1 regressions: library, programs, weeks, templates and schedule.

The module uses the shared ``api`` fixture (SQLite and PostgreSQL, two isolated
users).  Every test creates its own users, so rows from one test never leak into
another assertion.
"""

import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import date
import threading

import pytest
from sqlalchemy.exc import IntegrityError

from app.api.workouts.programs import (
    ScheduleEntryInput,
    ScheduleInput,
    ScheduleSetPatch,
    save_schedule,
    update_schedule_set,
)
from app.models.models import (
    ProgramScheduleEntry,
    ScheduleEntryExercise,
    ScheduleEntrySet,
    TemplateExercise,
    User,
    WorkoutProgram,
)

PREFIX = "/api/v1/workouts"


def _switch(api, user):
    api.holder["user"] = user


def _name(prefix="Program"):
    return f"{prefix} {uuid.uuid4().hex[:8]}"


def _program(api, **overrides):
    body = {
        "name": _name(),
        "description": "8-week block",
        "goal": "hypertrophy",
        "duration_weeks": 8,
        "start_date": "2026-12-14",
    }
    body.update(overrides)
    response = api.client.post(f"{PREFIX}/programs", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def _week(api, program_id, week_number=1, **overrides):
    body = {"week_number": week_number, "week_type": "normal"}
    body.update(overrides)
    response = api.client.post(
        f"{PREFIX}/programs/{program_id}/weeks", json=body
    )
    assert response.status_code == 201, response.text
    return response.json()


def _exercise(api, name=None, primary=None, secondary=None, **overrides):
    body = {
        "name": name or _name("Exercise"),
        "description": "Personal exercise",
        "equipment": "cable",
        "movement_type": "isolation",
        "primary_muscle_groups": primary if primary is not None else ["chest"],
        "secondary_muscle_groups": secondary if secondary is not None else [],
    }
    body.update(overrides)
    response = api.client.post(f"{PREFIX}/exercises", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def _system_exercise(api, name="Bench Press"):
    response = api.client.get(
        f"{PREFIX}/exercises",
        params={"scope": "system", "search": name, "limit": 100},
    )
    assert response.status_code == 200, response.text
    matches = [row for row in response.json()["items"] if row["name"] == name]
    assert matches, f"system exercise {name!r} was not seeded"
    return matches[0]


def _template(api, name=None):
    response = api.client.post(
        f"{PREFIX}/templates",
        json={"name": name or _name("Push"), "description": "Chest day"},
    )
    assert response.status_code == 201, response.text
    return response.json()


def _template_exercise(api, template_id, exercise_id, **overrides):
    body = {"exercise_id": exercise_id}
    body.update(overrides)
    response = api.client.post(
        f"{PREFIX}/templates/{template_id}/exercises", json=body
    )
    assert response.status_code == 201, response.text
    return response.json()


def _set(api, template_id, template_exercise_id, **overrides):
    body = {
        "set_type": "working",
        "target_reps_min": 8,
        "target_reps_max": 10,
        "target_weight": 60,
    }
    body.update(overrides)
    response = api.client.post(
        f"{PREFIX}/templates/{template_id}/exercises/{template_exercise_id}/sets",
        json=body,
    )
    assert response.status_code == 201, response.text
    return response.json()


def _schedule(api, program_id, week_id, entries):
    return api.client.put(
        f"{PREFIX}/programs/{program_id}/weeks/{week_id}/schedule",
        json={"entries": entries},
    )


# ---------------------------------------------------------------------------
# Exercise library
# ---------------------------------------------------------------------------


def test_muscle_groups_and_system_exercises_are_seeded(api):
    groups = api.client.get(f"{PREFIX}/muscle-groups")
    assert groups.status_code == 200
    keys = [row["key"] for row in groups.json()]
    assert len(keys) == 16
    assert keys[0] == "chest"
    assert "front_delts" in keys
    orders = [row["sort_order"] for row in groups.json()]
    assert orders == sorted(orders)

    bench = _system_exercise(api, "Bench Press")
    assert bench["is_system"] is True
    assert "chest" in bench["muscle_groups"]["primary"]
    assert "triceps" in bench["muscle_groups"]["secondary"]
    assert api.client.get(f"{PREFIX}/exercises/{bench['id']}").status_code == 200


def test_personal_exercise_crud_filters_and_pagination(api):
    created = _exercise(
        api,
        primary=["lats", "back"],
        secondary=["biceps"],
    )
    exercise_id = created["id"]
    assert created["is_system"] is False
    assert created["muscle_groups"]["primary"] == ["back", "lats"]
    assert created["muscle_groups"]["secondary"] == ["biceps"]

    personal = api.client.get(
        f"{PREFIX}/exercises", params={"scope": "personal"}
    ).json()
    assert [row["id"] for row in personal["items"]] == [exercise_id]

    system = api.client.get(
        f"{PREFIX}/exercises", params={"scope": "system", "limit": 100}
    ).json()
    assert exercise_id not in {row["id"] for row in system["items"]}

    by_group = api.client.get(
        f"{PREFIX}/exercises", params={"muscle_group": "lats"}
    ).json()
    assert exercise_id in {row["id"] for row in by_group["items"]}

    by_equipment = api.client.get(
        f"{PREFIX}/exercises", params={"equipment": "CABLE"}
    ).json()
    assert exercise_id in {row["id"] for row in by_equipment["items"]}

    patched = api.client.patch(
        f"{PREFIX}/exercises/{exercise_id}",
        json={
            "name": "Renamed row",
            "primary_muscle_groups": ["traps"],
            "secondary_muscle_groups": ["forearms"],
        },
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["name"] == "Renamed row"
    assert patched.json()["muscle_groups"] == {
        "primary": ["traps"],
        "secondary": ["forearms"],
    }

    first_page = api.client.get(
        f"{PREFIX}/exercises",
        params={"scope": "system", "limit": 2, "offset": 0},
    ).json()
    assert len(first_page["items"]) == 2
    assert first_page["has_more"] is True
    second_page = api.client.get(
        f"{PREFIX}/exercises",
        params={"scope": "system", "limit": 2, "offset": 2},
    ).json()
    assert {
        row["id"] for row in first_page["items"]
    }.isdisjoint({row["id"] for row in second_page["items"]})

    assert api.client.delete(f"{PREFIX}/exercises/{exercise_id}").status_code == 204
    assert api.client.get(f"{PREFIX}/exercises/{exercise_id}").status_code == 404


def test_exercise_validation_mass_assignment_and_system_protection(api):
    for body in (
        {"name": ""},
        {"name": "ok", "primary_muscle_groups": ["not_a_muscle"]},
        {"name": "ok", "primary_muscle_groups": ["chest"], "secondary_muscle_groups": ["chest"]},
        {"name": "ok", "is_system": True},
    ):
        response = api.client.post(f"{PREFIX}/exercises", json=body)
        assert response.status_code == 422, (body, response.text)

    bench = _system_exercise(api)
    assert api.client.patch(
        f"{PREFIX}/exercises/{bench['id']}", json={"name": "Changed"}
    ).status_code == 403
    assert api.client.delete(f"{PREFIX}/exercises/{bench['id']}").status_code == 403

    mine = _exercise(api)
    assert api.client.patch(
        f"{PREFIX}/exercises/{mine['id']}", json={"is_system": True}
    ).status_code == 422

    injected = api.client.get(
        f"{PREFIX}/exercises", params={"search": "' OR 1=1 --"}
    )
    assert injected.status_code == 200
    assert injected.json()["items"] == []


def test_exercise_referenced_by_template_cannot_be_deleted(api):
    banner = _exercise(api, primary=["chest"])
    template = _template(api)
    row = _template_exercise(api, template["id"], banner["id"])

    blocked = api.client.delete(f"{PREFIX}/exercises/{banner['id']}")
    assert blocked.status_code == 409, blocked.text

    assert api.client.delete(
        f"{PREFIX}/templates/{template['id']}/exercises/{row['id']}"
    ).status_code == 204
    assert api.client.delete(f"{PREFIX}/exercises/{banner['id']}").status_code == 204


# ---------------------------------------------------------------------------
# Programs and weeks
# ---------------------------------------------------------------------------


def test_program_crud_status_and_validation(api):
    created = _program(api, start_date="2026-12-14")
    assert created["status"] == "draft"
    assert created["weeks_count"] == 0
    assert created["start_date"] == "2026-12-14"

    listed = api.client.get(f"{PREFIX}/programs").json()
    assert [row["id"] for row in listed["items"]] == [created["id"]]

    patched = api.client.patch(
        f"{PREFIX}/programs/{created['id']}",
        json={"name": "Renamed block", "duration_weeks": 6, "goal": None},
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["name"] == "Renamed block"
    assert patched.json()["duration_weeks"] == 6
    assert patched.json()["goal"] is None

    assert api.client.post(
        f"{PREFIX}/programs/{created['id']}/activate"
    ).json()["status"] == "active"
    assert api.client.post(
        f"{PREFIX}/programs/{created['id']}/archive"
    ).json()["status"] == "archived"
    assert api.client.post(
        f"{PREFIX}/programs/{created['id']}/activate"
    ).json()["status"] == "active"

    second = _program(api)
    conflict = api.client.post(f"{PREFIX}/programs/{second['id']}/activate")
    assert conflict.status_code == 409, conflict.text
    assert conflict.json()["detail"].startswith("Another program")

    for body in (
        {"name": "", "duration_weeks": 4},
        {"name": "x", "duration_weeks": 0},
        {"name": "x", "duration_weeks": 105},
        {"name": "x", "duration_weeks": 4, "status": "active"},
    ):
        response = api.client.post(f"{PREFIX}/programs", json=body)
        assert response.status_code == 422, (body, response.text)

    assert api.client.delete(f"{PREFIX}/programs/{created['id']}").status_code == 204
    assert api.client.get(f"{PREFIX}/programs/{created['id']}").status_code == 404


def test_weeks_are_unique_bounded_and_copyable(api):
    program = _program(api, duration_weeks=4)
    week_one = _week(api, program["id"], 1, name="Base", week_type="volume")

    duplicate = api.client.post(
        f"{PREFIX}/programs/{program['id']}/weeks",
        json={"week_number": 1},
    )
    assert duplicate.status_code == 409

    beyond = api.client.post(
        f"{PREFIX}/programs/{program['id']}/weeks",
        json={"week_number": 5},
    )
    assert beyond.status_code == 422

    invalid_type = api.client.post(
        f"{PREFIX}/programs/{program['id']}/weeks",
        json={"week_number": 2, "week_type": "impossible"},
    )
    assert invalid_type.status_code == 422

    week_two = _week(api, program["id"], 2)
    patched = api.client.patch(
        f"{PREFIX}/programs/{program['id']}/weeks/{week_two['id']}",
        json={"name": "Volume", "week_type": "deload", "notes": "Light"},
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["week_type"] == "deload"

    template = _template(api)
    bench = _system_exercise(api)
    _template_exercise(api, template["id"], bench["id"])
    saved = _schedule(
        api,
        program["id"],
        week_one["id"],
        [
            {"day_of_week": 1, "template_id": template["id"]},
            {"day_of_week": 4, "title": "Mobility", "notes": "Optional"},
        ],
    )
    assert saved.status_code == 200, saved.text

    copied = api.client.post(
        f"{PREFIX}/programs/{program['id']}/weeks/{week_one['id']}/copy",
        json={"target_week_number": 3},
    )
    assert copied.status_code == 201, copied.text
    copied_week = copied.json()
    assert copied_week["week_number"] == 3
    assert copied_week["week_type"] == "volume"
    assert {entry["day_of_week"] for entry in copied_week["schedule"]} == {1, 4}
    assert copied_week["schedule"][0]["template_id"] == template["id"]

    default_copy = api.client.post(
        f"{PREFIX}/programs/{program['id']}/weeks/{week_one['id']}/copy"
    )
    assert default_copy.status_code == 201
    assert default_copy.json()["week_number"] == 4

    exhausted = api.client.post(
        f"{PREFIX}/programs/{program['id']}/weeks/{week_one['id']}/copy"
    )
    assert exhausted.status_code == 422

    repeated = api.client.post(
        f"{PREFIX}/programs/{program['id']}/weeks/{week_one['id']}/copy",
        json={"target_week_number": 3},
    )
    assert repeated.status_code == 409

    assert api.client.patch(
        f"{PREFIX}/programs/{program['id']}",
        json={"duration_weeks": 2},
    ).status_code == 409

    assert api.client.delete(
        f"{PREFIX}/programs/{program['id']}/weeks/{week_two['id']}"
    ).status_code == 204
    schedule = api.client.get(
        f"{PREFIX}/programs/{program['id']}/schedule"
    ).json()
    assert week_two["id"] not in {week["id"] for week in schedule["weeks"]}


# ---------------------------------------------------------------------------
# Templates and planned sets
# ---------------------------------------------------------------------------


def test_template_exercises_sets_and_validation(api):
    template = _template(api)
    bench = _system_exercise(api)
    row = _template_exercise(
        api, template["id"], bench["id"], rest_seconds=120, notes="Pause"
    )
    assert row["exercise_name"] == "Bench Press"
    assert row["exercise_is_system"] is True

    first = _set(api, template["id"], row["id"])
    assert first["set_number"] == 1
    second = _set(
        api,
        template["id"],
        row["id"],
        set_type="warmup",
        target_weight=None,
        target_reps_min=12,
        target_reps_max=15,
    )
    assert second["set_number"] == 2

    duplicate = api.client.post(
        f"{PREFIX}/templates/{template['id']}/exercises/{row['id']}/sets",
        json={
            "set_number": 2,
            "target_reps_min": 8,
            "target_reps_max": 10,
        },
    )
    assert duplicate.status_code == 409

    for body in (
        {"target_reps_min": 10, "target_reps_max": 8},
        {"target_reps_min": 0, "target_reps_max": 8},
        {"target_reps_min": 8, "target_reps_max": 10, "target_weight": -1},
        {"target_reps_min": 8, "target_reps_max": 10, "target_rir": 11},
        {"target_reps_min": 8, "target_reps_max": 10, "target_rpe": 0},
        {"target_reps_min": 8, "target_reps_max": 10, "rest_seconds": -1},
        {"target_reps_min": 8, "target_reps_max": 10, "set_type": "amrap"},
    ):
        response = api.client.post(
            f"{PREFIX}/templates/{template['id']}/exercises/{row['id']}/sets",
            json=body,
        )
        assert response.status_code == 422, (body, response.text)

    patched = api.client.patch(
        f"{PREFIX}/templates/{template['id']}/exercises/{row['id']}/sets/{first['id']}",
        json={"target_weight": 62.5, "target_reps_min": 6, "target_reps_max": 8},
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["target_weight"] == 62.5

    invalid_patch = api.client.patch(
        f"{PREFIX}/templates/{template['id']}/exercises/{row['id']}/sets/{first['id']}",
        json={"target_reps_max": 5},
    )
    assert invalid_patch.status_code == 422

    detail = api.client.get(f"{PREFIX}/templates/{template['id']}").json()
    assert detail["exercise_count"] == 1
    # Warmups count as planned sets but are excluded from working tonnage.
    assert detail["planned_sets"] == 2
    assert detail["working_sets"] == 1
    assert detail["planned_volume"] == 62.5 * 6
    assert detail["unknown_weight_sets"] == 0
    assert len(detail["exercises"][0]["sets"]) == 2

    assert api.client.delete(
        f"{PREFIX}/templates/{template['id']}/exercises/{row['id']}/sets/{second['id']}"
    ).status_code == 204
    assert api.client.delete(
        f"{PREFIX}/templates/{template['id']}/exercises/{row['id']}"
    ).status_code == 204
    assert api.client.delete(f"{PREFIX}/templates/{template['id']}").status_code == 204
    assert api.client.get(f"{PREFIX}/templates/{template['id']}").status_code == 404


def test_template_unknown_weight_is_not_counted_as_zero(api):
    template = _template(api)
    exercise = _exercise(api, primary=["quadriceps"])
    row = _template_exercise(api, template["id"], exercise["id"])
    _set(
        api,
        template["id"],
        row["id"],
        target_weight=None,
        target_reps_min=5,
        target_reps_max=5,
    )
    _set(
        api,
        template["id"],
        row["id"],
        target_weight=100,
        target_reps_min=5,
        target_reps_max=5,
        set_number=2,
    )
    detail = api.client.get(f"{PREFIX}/templates/{template['id']}").json()
    assert detail["planned_sets"] == 2
    assert detail["working_sets"] == 2
    assert detail["planned_volume"] == 500
    assert detail["unknown_weight_sets"] == 1


def test_deleting_template_keeps_schedule_day_but_clears_template(api):
    program = _program(api)
    week = _week(api, program["id"], 1)
    template = _template(api)
    bench = _system_exercise(api)
    _template_exercise(api, template["id"], bench["id"])
    assert _schedule(
        api,
        program["id"],
        week["id"],
        [{"day_of_week": 2, "template_id": template["id"], "title": "Push"}],
    ).status_code == 200

    assert api.client.delete(f"{PREFIX}/templates/{template['id']}").status_code == 204
    schedule = api.client.get(
        f"{PREFIX}/programs/{program['id']}/schedule"
    ).json()
    entry = schedule["weeks"][0]["schedule"][0]
    assert entry["day_of_week"] == 2
    assert entry["template_id"] is None
    assert entry["template_name"] is None
    assert entry["title"] == "Push"
    assert entry["planned_sets"] == 0


# ---------------------------------------------------------------------------
# Weekly schedule
# ---------------------------------------------------------------------------


def test_schedule_put_replaces_entries_and_validates_ownership(api):
    program = _program(api)
    week = _week(api, program["id"], 1)
    template = _template(api)
    bench = _system_exercise(api)
    _template_exercise(api, template["id"], bench["id"])

    for entries in (
        [{"day_of_week": 0}],
        [{"day_of_week": 8}],
        [{"day_of_week": 1}, {"day_of_week": 1}],
    ):
        response = _schedule(api, program["id"], week["id"], entries)
        assert response.status_code == 422, (entries, response.text)

    first = _schedule(
        api,
        program["id"],
        week["id"],
        [
            {"day_of_week": 1, "template_id": template["id"]},
            {"day_of_week": 3, "title": "Cardio"},
        ],
    )
    assert first.status_code == 200, first.text
    assert len(first.json()["schedule"]) == 2

    second = _schedule(
        api, program["id"], week["id"], [{"day_of_week": 5, "title": "Only"}]
    )
    assert second.status_code == 200, second.text
    assert [(entry["day_of_week"], entry["title"]) for entry in second.json()["schedule"]] == [(5, "Only")]

    cleared = _schedule(api, program["id"], week["id"], [])
    assert cleared.status_code == 200
    assert cleared.json()["schedule"] == []

    # PUT is idempotent: the same body produces the same state twice.
    payload = [{"day_of_week": 4, "template_id": template["id"]}]
    once = _schedule(api, program["id"], week["id"], payload)
    twice = _schedule(api, program["id"], week["id"], payload)
    assert once.status_code == twice.status_code == 200
    assert once.json() == twice.json()

    other = _template(api, name=_name("Other"))
    assert other["id"] != 999999999
    foreign = _schedule(
        api, program["id"], week["id"], [{"day_of_week": 2, "template_id": 999999999}]
    )
    assert foreign.status_code == 404


# ---------------------------------------------------------------------------
# Ownership / IDOR
# ---------------------------------------------------------------------------


def test_workout_entities_are_isolated_between_users(api):
    user_one = api.user1
    user_two = api.user2

    personal = _exercise(api, name=_name("Private"))
    program = _program(api)
    week = _week(api, program["id"], 1)
    template = _template(api)
    row = _template_exercise(api, template["id"], personal["id"])
    item = _set(api, template["id"], row["id"])
    assert _schedule(
        api,
        program["id"],
        week["id"],
        [{"day_of_week": 1, "template_id": template["id"]}],
    ).status_code == 200

    _switch(api, user_two)
    try:
        assert api.client.get(f"{PREFIX}/exercises/{personal['id']}").status_code == 404
        assert api.client.patch(
            f"{PREFIX}/exercises/{personal['id']}", json={"name": "Stolen"}
        ).status_code == 404
        assert api.client.delete(f"{PREFIX}/exercises/{personal['id']}").status_code == 404

        assert api.client.get(f"{PREFIX}/programs/{program['id']}").status_code == 404
        assert api.client.patch(
            f"{PREFIX}/programs/{program['id']}", json={"name": "Stolen"}
        ).status_code == 404
        assert api.client.delete(f"{PREFIX}/programs/{program['id']}").status_code == 404
        assert api.client.post(
            f"{PREFIX}/programs/{program['id']}/activate"
        ).status_code == 404
        assert api.client.get(
            f"{PREFIX}/programs/{program['id']}/schedule"
        ).status_code == 404
        assert api.client.patch(
            f"{PREFIX}/programs/{program['id']}/weeks/{week['id']}",
            json={"name": "Stolen"},
        ).status_code == 404
        assert api.client.delete(
            f"{PREFIX}/programs/{program['id']}/weeks/{week['id']}"
        ).status_code == 404

        assert api.client.get(f"{PREFIX}/templates/{template['id']}").status_code == 404
        assert api.client.patch(
            f"{PREFIX}/templates/{template['id']}", json={"name": "Stolen"}
        ).status_code == 404
        assert api.client.delete(
            f"{PREFIX}/templates/{template['id']}"
        ).status_code == 404
        assert api.client.post(
            f"{PREFIX}/templates/{template['id']}/exercises",
            json={"exercise_id": personal["id"]},
        ).status_code == 404
        assert api.client.patch(
            f"{PREFIX}/templates/{template['id']}/exercises/{row['id']}",
            json={"notes": "Stolen"},
        ).status_code == 404
        assert api.client.patch(
            f"{PREFIX}/templates/{template['id']}/exercises/{row['id']}/sets/{item['id']}",
            json={"target_weight": 1},
        ).status_code == 404
        assert api.client.delete(
            f"{PREFIX}/templates/{template['id']}/exercises/{row['id']}/sets/{item['id']}"
        ).status_code == 404

        # A foreign program/template/exercise cannot be reused in own data.
        own_program = _program(api)
        own_week = _week(api, own_program["id"], 1)
        own_template = _template(api)
        assert api.client.post(
            f"{PREFIX}/templates/{own_template['id']}/exercises",
            json={"exercise_id": personal["id"]},
        ).status_code == 404
        assert _schedule(
            api, own_program["id"], own_week["id"],
            [{"day_of_week": 1, "template_id": template["id"]}],
        ).status_code == 404
        assert _schedule(
            api, own_program["id"], own_week["id"],
            [{"day_of_week": 1, "template_id": own_template["id"]}],
        ).status_code == 200

        listed = api.client.get(f"{PREFIX}/programs").json()
        assert program["id"] not in {row["id"] for row in listed["items"]}
        templates = api.client.get(f"{PREFIX}/templates").json()
        assert template["id"] not in {row["id"] for row in templates["items"]}
    finally:
        _switch(api, user_one)


def test_active_program_unique_index_is_enforced(api):
    program = _program(api)
    assert api.client.post(
        f"{PREFIX}/programs/{program['id']}/activate"
    ).status_code == 200

    # Bypass the API and hit the partial unique index directly.
    duplicate = WorkoutProgram(
        user_id=api.user1.id,
        name="Second active",
        duration_weeks=4,
        status="active",
        start_date=date(2026, 12, 14),
    )
    api.db.add(duplicate)
    with pytest.raises(IntegrityError):
        api.db.commit()
    api.db.rollback()


# ---------------------------------------------------------------------------
# Independent weekly snapshots
# ---------------------------------------------------------------------------


def _schedule_entry(api, program_id, week_id, entry_id):
    response = api.client.get(
        f"{PREFIX}/programs/{program_id}/weeks/{week_id}/schedule/{entry_id}"
    )
    assert response.status_code == 200, response.text
    return response.json()


def _entry_ids(api, program_id, week_id):
    weeks = api.client.get(
        f"{PREFIX}/programs/{program_id}/schedule"
    ).json()["weeks"]
    week = next(item for item in weeks if item["id"] == week_id)
    return {item["day_of_week"]: item for item in week["schedule"]}


def _snapshot_set(api, program_id, week_id, entry, exercise, **overrides):
    body = {
        "set_type": "working",
        "target_reps_min": 8,
        "target_reps_max": 10,
        "target_weight": 60,
    }
    body.update(overrides)
    response = api.client.post(
        f"{PREFIX}/programs/{program_id}/weeks/{week_id}/schedule/"
        f"{entry['id']}/exercises/{exercise['id']}/sets",
        json=body,
    )
    assert response.status_code == 201, response.text
    return response.json()


def test_assigning_one_template_to_two_weeks_creates_independent_plans(api):
    program = _program(api, duration_weeks=4)
    week_one = _week(api, program["id"], 1)
    week_two = _week(api, program["id"], 2)
    template = _template(api)
    bench = _system_exercise(api)
    template_exercise = _template_exercise(api, template["id"], bench["id"])
    template_set = _set(api, template["id"], template_exercise["id"])
    assert _schedule(
        api,
        program["id"],
        week_one["id"],
        [{"day_of_week": 1, "template_id": template["id"]}],
    ).status_code == 200
    assert _schedule(
        api,
        program["id"],
        week_two["id"],
        [{"day_of_week": 1, "template_id": template["id"]}],
    ).status_code == 200

    entry_one = _entry_ids(api, program["id"], week_one["id"])[1]
    entry_two = _entry_ids(api, program["id"], week_two["id"])[1]
    detail_one = _schedule_entry(
        api, program["id"], week_one["id"], entry_one["id"]
    )
    assert (
        detail_one["exercises"][0]["source_template_exercise_id"]
        == template_exercise["id"]
    )
    # A copied/snapshotted exercise does not depend on the live template row.
    snapshot_id = detail_one["exercises"][0]["id"]
    assert snapshot_id != template_exercise["id"]

    detail_two = _schedule_entry(
        api, program["id"], week_two["id"], entry_two["id"]
    )
    assert detail_one["exercises"][0]["id"] != detail_two["exercises"][0]["id"]
    assert (
        detail_one["exercises"][0]["sets"][0]["id"]
        != detail_two["exercises"][0]["sets"][0]["id"]
    )
    assert detail_one["exercises"][0]["sets"][0]["target_weight"] == 60

    # Editing the source template does not touch either assigned week.
    patched_template = api.client.patch(
        f"{PREFIX}/templates/{template['id']}/exercises/"
        f"{template_exercise['id']}/sets/{template_set['id']}",
        json={"target_weight": 80, "target_reps_min": 5},
    )
    assert patched_template.status_code == 200, patched_template.text
    assert _schedule_entry(
        api, program["id"], week_one["id"], entry_one["id"]
    )["exercises"][0]["sets"][0]["target_weight"] == 60
    assert _schedule_entry(
        api, program["id"], week_two["id"], entry_two["id"]
    )["exercises"][0]["sets"][0]["target_weight"] == 60

    # Editing week one does not touch week two or the source template.
    week_one_set = detail_one["exercises"][0]["sets"][0]
    edited = api.client.patch(
        f"{PREFIX}/programs/{program['id']}/weeks/{week_one['id']}/schedule/"
        f"{entry_one['id']}/exercises/{detail_one['exercises'][0]['id']}/sets/"
        f"{week_one_set['id']}",
        json={"target_weight": 70},
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["target_weight"] == 70
    assert _schedule_entry(
        api, program["id"], week_two["id"], entry_two["id"]
    )["exercises"][0]["sets"][0]["target_weight"] == 60
    template_detail = api.client.get(f"{PREFIX}/templates/{template['id']}").json()
    assert template_detail["exercises"][0]["sets"][0]["target_weight"] == 80


def _run_schedule_in_session(api, function, barrier=None):
    session = api.Session()
    try:
        user = session.get(User, api.user1.id)
        if barrier is not None:
            barrier.wait(timeout=10)
        return function(session, user)
    except Exception as error:  # noqa: BLE001 - reported to the assertion
        return error
    finally:
        session.close()


def _assert_coherent_entry(api, program_id, week_id, entry_id):
    session = api.Session()
    try:
        entry = session.get(ProgramScheduleEntry, entry_id)
        assert entry is not None
        selected = entry.template_id
        assert selected is not None
        source_ids = {
            row.id
            for row in session.query(TemplateExercise).filter_by(
                template_id=selected
            )
        }
        rows = (
            session.query(ScheduleEntryExercise)
            .filter_by(schedule_entry_id=entry_id)
            .all()
        )
        assert rows
        assert {
            row.source_template_exercise_id for row in rows
        } == source_ids
        return selected, rows
    finally:
        session.close()


def test_concurrent_template_assignment_keeps_one_coherent_snapshot(api):
    program = _program(api, duration_weeks=4)
    week = _week(api, program["id"], 1)
    bench = _system_exercise(api, "Bench Press")
    squat = _system_exercise(api, "Back Squat")
    first = _template(api, name=_name("First"))
    second = _template(api, name=_name("Second"))
    _template_exercise(api, first["id"], bench["id"])
    _template_exercise(api, second["id"], squat["id"])

    barrier = threading.Barrier(2)
    payloads = (first["id"], second["id"])

    def assign(template_id):
        return lambda session, user: save_schedule(
            program["id"],
            week["id"],
            ScheduleInput(
                entries=[
                    ScheduleEntryInput(day_of_week=1, template_id=template_id)
                ]
            ),
            db=session,
            user=user,
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(
            pool.map(
                lambda template_id: _run_schedule_in_session(
                    api, assign(template_id), barrier
                ),
                payloads,
            )
        )

    assert not [result for result in results if isinstance(result, Exception)]
    entry = _entry_ids(api, program["id"], week["id"])[1]
    selected, rows = _assert_coherent_entry(
        api, program["id"], week["id"], entry["id"]
    )
    assert selected in payloads
    assert len(rows) == 1


def test_concurrent_full_put_and_set_patch_stay_coherent(api):
    program = _program(api, duration_weeks=4)
    week = _week(api, program["id"], 1)
    bench = _system_exercise(api, "Bench Press")
    squat = _system_exercise(api, "Back Squat")
    first = _template(api, name=_name("First"))
    second = _template(api, name=_name("Second"))
    first_row = _template_exercise(api, first["id"], bench["id"])
    _set(api, first["id"], first_row["id"], target_weight=60)
    _template_exercise(api, second["id"], squat["id"])
    assert _schedule(
        api,
        program["id"],
        week["id"],
        [{"day_of_week": 1, "template_id": first["id"]}],
    ).status_code == 200
    entry = _entry_ids(api, program["id"], week["id"])[1]
    detail = _schedule_entry(api, program["id"], week["id"], entry["id"])
    snapshot_exercise = detail["exercises"][0]
    snapshot_set = snapshot_exercise["sets"][0]

    barrier = threading.Barrier(2)

    def replace_week(session, user):
        return save_schedule(
            program["id"],
            week["id"],
            ScheduleInput(
                entries=[
                    ScheduleEntryInput(day_of_week=1, template_id=second["id"])
                ]
            ),
            db=session,
            user=user,
        )

    def patch_set(session, user):
        return update_schedule_set(
            program["id"],
            week["id"],
            entry["id"],
            snapshot_exercise["id"],
            snapshot_set["id"],
            ScheduleSetPatch(target_weight=99),
            db=session,
            user=user,
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = [
            pool.submit(_run_schedule_in_session, api, replace_week, barrier),
            pool.submit(_run_schedule_in_session, api, patch_set, barrier),
        ]
        replace_result, patch_result = [future.result() for future in results]

    assert not isinstance(replace_result, Exception)
    if isinstance(patch_result, Exception):
        assert getattr(patch_result, "status_code", None) == 404
    selected, rows = _assert_coherent_entry(
        api, program["id"], week["id"], entry["id"]
    )
    assert selected == second["id"]
    assert len(rows) == 1


def test_concurrent_mutations_on_different_weeks_do_not_interfere(api):
    program = _program(api, duration_weeks=4)
    week_one = _week(api, program["id"], 1)
    week_two = _week(api, program["id"], 2)
    bench = _system_exercise(api, "Bench Press")
    squat = _system_exercise(api, "Back Squat")
    first = _template(api, name=_name("First"))
    second = _template(api, name=_name("Second"))
    _template_exercise(api, first["id"], bench["id"])
    _template_exercise(api, second["id"], squat["id"])

    def assign(week_id, template_id):
        return lambda session, user: save_schedule(
            program["id"],
            week_id,
            ScheduleInput(
                entries=[
                    ScheduleEntryInput(day_of_week=1, template_id=template_id)
                ]
            ),
            db=session,
            user=user,
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(
            pool.map(
                _run_schedule_in_session,
                [api, api],
                [
                    assign(week_one["id"], first["id"]),
                    assign(week_two["id"], second["id"]),
                ],
            )
        )
    assert not [result for result in results if isinstance(result, Exception)]
    entry_one = _entry_ids(api, program["id"], week_one["id"])[1]
    entry_two = _entry_ids(api, program["id"], week_two["id"])[1]
    assert _assert_coherent_entry(
        api, program["id"], week_one["id"], entry_one["id"]
    )[0] == first["id"]
    assert _assert_coherent_entry(
        api, program["id"], week_two["id"], entry_two["id"]
    )[0] == second["id"]





def test_week_copy_duplicates_snapshots_independently(api):
    program = _program(api, duration_weeks=4)
    week_one = _week(api, program["id"], 1)
    template = _template(api)
    bench = _system_exercise(api)
    row = _template_exercise(api, template["id"], bench["id"])
    _set(api, template["id"], row["id"])
    assert _schedule(
        api,
        program["id"],
        week_one["id"],
        [{"day_of_week": 1, "template_id": template["id"]}],
    ).status_code == 200

    copied = api.client.post(
        f"{PREFIX}/programs/{program['id']}/weeks/{week_one['id']}/copy",
        json={"target_week_number": 2},
    )
    assert copied.status_code == 201, copied.text
    copy_week = copied.json()
    source_entry = _entry_ids(api, program["id"], week_one["id"])[1]
    target_entry = copy_week["schedule"][0]
    source = _schedule_entry(
        api, program["id"], week_one["id"], source_entry["id"]
    )
    target = _schedule_entry(
        api, program["id"], week_two_id := copy_week["id"], target_entry["id"]
    )
    assert source["exercises"][0]["id"] != target["exercises"][0]["id"]
    assert source["exercises"][0]["sets"][0]["id"] != target["exercises"][0]["sets"][0]["id"]

    api.client.patch(
        f"{PREFIX}/programs/{program['id']}/weeks/{week_one['id']}/schedule/"
        f"{source_entry['id']}/exercises/{source['exercises'][0]['id']}/sets/"
        f"{source['exercises'][0]['sets'][0]['id']}",
        json={"target_weight": 90},
    )
    assert _schedule_entry(
        api, program["id"], week_two_id, target_entry["id"]
    )["exercises"][0]["sets"][0]["target_weight"] == 60


def test_schedule_put_preserves_week_edits_and_reassigns_only_on_template_change(api):
    program = _program(api, duration_weeks=4)
    week = _week(api, program["id"], 1)
    template = _template(api)
    bench = _system_exercise(api)
    row = _template_exercise(api, template["id"], bench["id"])
    _set(api, template["id"], row["id"])
    payload = [{"day_of_week": 1, "template_id": template["id"]}]
    assert _schedule(api, program["id"], week["id"], payload).status_code == 200
    entry = _entry_ids(api, program["id"], week["id"])[1]
    detail = _schedule_entry(api, program["id"], week["id"], entry["id"])
    snapshot_set = detail["exercises"][0]["sets"][0]
    api.client.patch(
        f"{PREFIX}/programs/{program['id']}/weeks/{week['id']}/schedule/"
        f"{entry['id']}/exercises/{detail['exercises'][0]['id']}/sets/"
        f"{snapshot_set['id']}",
        json={"target_weight": 72.5},
    )

    # Same template in a full-week PUT must not reset the edited week plan.
    again = _schedule(api, program["id"], week["id"], payload)
    assert again.status_code == 200
    assert _schedule_entry(
        api, program["id"], week["id"], entry["id"]
    )["exercises"][0]["sets"][0]["target_weight"] == 72.5

    # A different template replaces the snapshot from the new source.
    replacement = _template(api, name=_name("Replacement"))
    replacement_row = _template_exercise(
        api, replacement["id"], bench["id"]
    )
    _set(api, replacement["id"], replacement_row["id"], target_weight=40)
    replaced = _schedule(
        api,
        program["id"],
        week["id"],
        [{"day_of_week": 1, "template_id": replacement["id"]}],
    )
    assert replaced.status_code == 200, replaced.text
    replaced_detail = _schedule_entry(
        api, program["id"], week["id"], entry["id"]
    )
    assert replaced_detail["template_id"] == replacement["id"]
    assert replaced_detail["exercises"][0]["sets"][0]["target_weight"] == 40

    # Clearing the template detaches the live reference and the weekly plan.
    cleared = _schedule(
        api, program["id"], week["id"], [{"day_of_week": 1}]
    )
    assert cleared.status_code == 200
    cleared_detail = _schedule_entry(
        api, program["id"], week["id"], entry["id"]
    )
    assert cleared_detail["template_id"] is None
    assert cleared_detail["exercises"] == []


def test_week_snapshot_survives_template_and_exercise_deletion(api):
    personal = _exercise(api, name=_name("Snapshot source"))
    template = _template(api)
    row = _template_exercise(api, template["id"], personal["id"])
    _set(api, template["id"], row["id"], target_weight=50, target_reps_min=5)
    program = _program(api)
    week = _week(api, program["id"], 1)
    assert _schedule(
        api,
        program["id"],
        week["id"],
        [{"day_of_week": 1, "template_id": template["id"]}],
    ).status_code == 200
    entry = _entry_ids(api, program["id"], week["id"])[1]

    assert api.client.delete(f"{PREFIX}/templates/{template['id']}").status_code == 204
    detail = _schedule_entry(api, program["id"], week["id"], entry["id"])
    assert detail["template_id"] is None
    assert detail["template_name"] is None
    assert detail["exercises"][0]["exercise_name"] == personal["name"]
    assert detail["exercises"][0]["sets"][0]["target_weight"] == 50

    assert api.client.delete(f"{PREFIX}/exercises/{personal['id']}").status_code == 204
    detail = _schedule_entry(api, program["id"], week["id"], entry["id"])
    assert detail["exercises"][0]["source_exercise_id"] is None
    assert detail["exercises"][0]["exercise_name"] == personal["name"]
    assert detail["exercises"][0]["sets"][0]["target_weight"] == 50


def test_custom_free_day_plan_and_planned_set_semantics(api):
    program = _program(api)
    week = _week(api, program["id"], 1)
    assert _schedule(
        api, program["id"], week["id"], [{"day_of_week": 2, "title": "Free"}]
    ).status_code == 200
    entry = _entry_ids(api, program["id"], week["id"])[2]

    added = api.client.post(
        f"{PREFIX}/programs/{program['id']}/weeks/{week['id']}/schedule/"
        f"{entry['id']}/exercises",
        json={"name": "Custom movement", "rest_seconds": 45},
    )
    assert added.status_code == 201, added.text
    exercise = added.json()
    assert exercise["source_exercise_id"] is None

    warmup = _snapshot_set(
        api, program["id"], week["id"], entry, exercise,
        set_type="warmup", target_weight=None, target_reps_min=12,
        target_reps_max=15,
    )
    working = _snapshot_set(
        api, program["id"], week["id"], entry, exercise,
        target_weight=50, target_reps_min=8, target_reps_max=10,
    )
    assert warmup["set_number"] == 1
    assert working["set_number"] == 2

    detail = _schedule_entry(api, program["id"], week["id"], entry["id"])
    assert detail["exercise_count"] == 1
    assert detail["planned_sets"] == 2
    assert detail["working_sets"] == 1
    assert detail["planned_volume"] == 400
    assert detail["unknown_weight_sets"] == 0

    # Re-saving the same free day keeps its custom plan.
    _schedule(api, program["id"], week["id"], [{"day_of_week": 2, "title": "Free"}])
    assert len(
        _schedule_entry(api, program["id"], week["id"], entry["id"])["exercises"]
    ) == 1


def test_snapshot_routes_are_isolated_between_users(api):
    user_one = api.user1
    user_two = api.user2
    private = _exercise(api, name=_name("Private source"))
    program = _program(api)
    week = _week(api, program["id"], 1)
    template = _template(api)
    bench = _system_exercise(api)
    row = _template_exercise(api, template["id"], bench["id"])
    _set(api, template["id"], row["id"])
    assert _schedule(
        api,
        program["id"],
        week["id"],
        [{"day_of_week": 1, "template_id": template["id"]}],
    ).status_code == 200
    entry = _entry_ids(api, program["id"], week["id"])[1]
    detail = _schedule_entry(api, program["id"], week["id"], entry["id"])
    exercise = detail["exercises"][0]
    snapshot_set = exercise["sets"][0]

    _switch(api, user_two)
    try:
        base = (
            f"{PREFIX}/programs/{program['id']}/weeks/{week['id']}/"
            f"schedule/{entry['id']}"
        )
        assert api.client.get(base).status_code == 404
        assert api.client.patch(base, json={"title": "Stolen"}).status_code == 404
        assert api.client.post(
            f"{base}/exercises", json={"name": "Stolen"}
        ).status_code == 404
        assert api.client.patch(
            f"{base}/exercises/{exercise['id']}", json={"name": "Stolen"}
        ).status_code == 404
        assert api.client.delete(
            f"{base}/exercises/{exercise['id']}"
        ).status_code == 404
        assert api.client.patch(
            f"{base}/exercises/{exercise['id']}/sets/{snapshot_set['id']}",
            json={"target_weight": 1},
        ).status_code == 404
        assert api.client.delete(
            f"{base}/exercises/{exercise['id']}/sets/{snapshot_set['id']}"
        ).status_code == 404

        own_program = _program(api)
        own_week = _week(api, own_program["id"], 1)
        own_entry = _schedule(
            api, own_program["id"], own_week["id"],
            [{"day_of_week": 1, "title": "Own"}],
        ).json()["schedule"][0]
        own_base = (
            f"{PREFIX}/programs/{own_program['id']}/weeks/{own_week['id']}/"
            f"schedule/{own_entry['id']}"
        )
        # A foreign personal exercise cannot be snapshotted into own data.
        assert api.client.post(
            f"{own_base}/exercises",
            json={"exercise_id": private["id"]},
        ).status_code == 404
        own_exercise = _exercise(api)
        assert api.client.post(
            f"{own_base}/exercises",
            json={"exercise_id": own_exercise["id"]},
        ).status_code == 201
    finally:
        _switch(api, user_one)


def test_deleting_program_cascades_weekly_plan(api):
    program = _program(api)
    week = _week(api, program["id"], 1)
    template = _template(api)
    bench = _system_exercise(api)
    row = _template_exercise(api, template["id"], bench["id"])
    _set(api, template["id"], row["id"])
    assert _schedule(
        api,
        program["id"],
        week["id"],
        [{"day_of_week": 1, "template_id": template["id"]}],
    ).status_code == 200

    entry = _entry_ids(api, program["id"], week["id"])[1]
    detail = _schedule_entry(api, program["id"], week["id"], entry["id"])
    assert detail["exercises"][0]["sets"]

    assert api.client.delete(f"{PREFIX}/programs/{program['id']}").status_code == 204

    from app.models.models import (
        ProgramScheduleEntry,
        ScheduleEntryExercise,
        ScheduleEntrySet,
    )

    assert api.db.query(ProgramScheduleEntry).filter_by(
        program_week_id=week["id"]
    ).count() == 0
    assert api.db.query(ScheduleEntryExercise).filter_by(
        schedule_entry_id=entry["id"]
    ).count() == 0
    assert api.db.query(ScheduleEntrySet).filter_by(
        schedule_entry_exercise_id=detail["exercises"][0]["id"]
    ).count() == 0
    # The source template and its plan are untouched by program deletion.
    assert api.client.get(f"{PREFIX}/templates/{template['id']}").status_code == 200


def test_sqlite_foreign_key_enforcement_is_active(sqlite_engine):
    from sqlalchemy import text

    with sqlite_engine.connect() as connection:
        assert connection.execute(text("PRAGMA foreign_keys")).scalar() == 1
        with pytest.raises(IntegrityError):
            connection.execute(
                text(
                    "INSERT INTO template_exercises "
                    "(template_id, exercise_id, sort_order, rest_seconds, "
                    "created_at, updated_at) "
                    "VALUES (999999999, 999999999, 0, 90, "
                    "CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                )
            )
        connection.rollback()


def test_cascade_does_not_delete_another_users_weekly_plan(api):
    program_one = _program(api)
    week_one = _week(api, program_one["id"], 1)
    assert _schedule(
        api, program_one["id"], week_one["id"],
        [{"day_of_week": 1, "title": "Mine"}],
    ).status_code == 200

    _switch(api, api.user2)
    try:
        program_two = _program(api)
        week_two = _week(api, program_two["id"], 1)
        saved = _schedule(
            api, program_two["id"], week_two["id"],
            [{"day_of_week": 1, "title": "Theirs"}],
        )
        assert saved.status_code == 200, saved.text
        entry_two = saved.json()["schedule"][0]
        added = api.client.post(
            f"{PREFIX}/programs/{program_two['id']}/weeks/{week_two['id']}/"
            f"schedule/{entry_two['id']}/exercises",
            json={"name": "Their movement"},
        )
        assert added.status_code == 201, added.text
        exercise_two = added.json()
        _snapshot_set(
            api, program_two["id"], week_two["id"], entry_two, exercise_two
        )
    finally:
        _switch(api, api.user1)

    assert api.client.delete(
        f"{PREFIX}/programs/{program_one['id']}"
    ).status_code == 204

    _switch(api, api.user2)
    try:
        survivor = _schedule_entry(
            api, program_two["id"], week_two["id"], entry_two["id"]
        )
        assert survivor["title"] == "Theirs"
        assert survivor["exercises"][0]["exercise_name"] == "Their movement"
        assert survivor["exercises"][0]["sets"][0]["target_weight"] == 60
        assert api.client.get(
            f"{PREFIX}/programs/{program_two['id']}"
        ).status_code == 200
    finally:
        _switch(api, api.user1)


def test_openapi_exposes_workout_response_schemas():
    from app.main import app

    schema = app.openapi()
    components = schema["components"]["schemas"]
    for name in (
        "ExerciseOut",
        "ExerciseListOut",
        "ProgramOut",
        "ProgramListOut",
        "WeekOut",
        "TemplateOut",
        "TemplateListOut",
        "ScheduleEntryOut",
        "ScheduleEntryDetailOut",
        "ScheduleOut",
        "SessionSummaryOut",
        "SessionOut",
        "SessionListOut",
        "LatestCompletedSessionOut",
        "SessionOverviewSummaryOut",
    ):
        assert name in components, name

    assert (
        components["SessionSummaryOut"]["properties"]["unknown_planned_sets"]["type"]
        == "integer"
    )
    assert (
        components["SessionOut"]["properties"]["unknown_planned_sets"]["type"]
        == "integer"
    )
    summary_route = schema["paths"]["/api/v1/workouts/sessions/summary"]["get"][
        "responses"
    ]
    assert summary_route["200"]["content"]["application/json"]["schema"][
        "$ref"
    ].endswith("/SessionOverviewSummaryOut")

    exercises = schema["paths"]["/api/v1/workouts/exercises"]["get"]["responses"]
    assert exercises["200"]["content"]["application/json"]["schema"]["$ref"].endswith(
        "/ExerciseListOut"
    )
    schedule = schema["paths"][
        "/api/v1/workouts/programs/{program_id}/weeks/{week_id}/schedule/{entry_id}"
    ]["get"]["responses"]
    assert schedule["200"]["content"]["application/json"]["schema"]["$ref"].endswith(
        "/ScheduleEntryDetailOut"
    )


def test_exercise_pagination_tie_breaker_is_stable_for_duplicate_names(api):
    duplicate_name = _name("Duplicate Press")
    created_ids = []
    for index in range(4):
        response = api.client.post(
            f"{PREFIX}/exercises",
            json={
                "name": duplicate_name,
                "description": f"Variant {index}",
                "equipment": "dumbbell",
                "movement_type": "horizontal_push",
                "primary_muscle_groups": ["chest"],
            },
        )
        assert response.status_code == 201, response.text
        created_ids.append(response.json()["id"])

    assert created_ids == sorted(created_ids)

    def collect_all(limit: int, **extra_params):
        collected = []
        offset = 0
        while True:
            response = api.client.get(
                f"{PREFIX}/exercises",
                params={"limit": limit, "offset": offset, **extra_params},
            )
            assert response.status_code == 200, response.text
            payload = response.json()
            collected.extend(payload["items"])
            if not payload["has_more"]:
                break
            offset += limit
        return collected

    # Paginate with limit=1 and limit=2 under search + muscle_group + equipment + scope=personal
    filter_params = {
        "search": duplicate_name,
        "muscle_group": "chest",
        "equipment": "dumbbell",
        "scope": "personal",
    }
    page_by_1 = collect_all(1, **filter_params)
    page_by_2 = collect_all(2, **filter_params)

    ids_by_1 = [item["id"] for item in page_by_1]
    ids_by_2 = [item["id"] for item in page_by_2]
    assert ids_by_1 == created_ids
    assert ids_by_2 == created_ids
    assert len(set(ids_by_1)) == 4

    # Under scope=all, system exercises remain ordered before personal exercises,
    # and duplicate personal names remain strictly ordered by id ascending.
    all_items = collect_all(2, search=duplicate_name, scope="all")
    assert [item["id"] for item in all_items] == created_ids

