"""Workout 1.0.2: session snapshots, actual results, finish and history."""

from concurrent.futures import ThreadPoolExecutor
import threading
import uuid

import pytest

from app.api.workouts.sessions import SessionInput, create_free_session
from app.models.models import User

PREFIX = "/api/v1/workouts"


def _name(prefix="Session"):
    return f"{prefix} {uuid.uuid4().hex[:8]}"


def _program(api, duration_weeks=8):
    response = api.client.post(
        f"{PREFIX}/programs",
        json={"name": _name("Program"), "duration_weeks": duration_weeks},
    )
    assert response.status_code == 201, response.text
    return response.json()


def _week(api, program_id, week_number=1):
    response = api.client.post(
        f"{PREFIX}/programs/{program_id}/weeks",
        json={"week_number": week_number, "week_type": "normal"},
    )
    assert response.status_code == 201, response.text
    return response.json()


def _template(api, name=None):
    response = api.client.post(
        f"{PREFIX}/templates",
        json={"name": name or _name("Template")},
    )
    assert response.status_code == 201, response.text
    return response.json()


def _system_exercise(api, name="Bench Press"):
    response = api.client.get(
        f"{PREFIX}/exercises",
        params={"scope": "system", "search": name, "limit": 100},
    )
    assert response.status_code == 200, response.text
    return next(item for item in response.json()["items"] if item["name"] == name)


def _template_exercise(api, template_id, exercise_id):
    response = api.client.post(
        f"{PREFIX}/templates/{template_id}/exercises",
        json={"exercise_id": exercise_id},
    )
    assert response.status_code == 201, response.text
    return response.json()


def _template_set(api, template_id, exercise_id, **overrides):
    body = {
        "set_type": "working",
        "target_reps_min": 8,
        "target_reps_max": 10,
        "target_weight": 60,
    }
    body.update(overrides)
    response = api.client.post(
        f"{PREFIX}/templates/{template_id}/exercises/{exercise_id}/sets",
        json=body,
    )
    assert response.status_code == 201, response.text
    return response.json()


def _schedule(api, program_id, week_id, entries):
    response = api.client.put(
        f"{PREFIX}/programs/{program_id}/weeks/{week_id}/schedule",
        json={"entries": entries},
    )
    assert response.status_code == 200, response.text
    return response.json()["schedule"]


def _session_from_schedule(api, program_id, week_id, entry_id, **body):
    body.setdefault("client_id", str(uuid.uuid4()))
    response = api.client.post(
        f"{PREFIX}/sessions/from-schedule/{program_id}/weeks/{week_id}/"
        f"schedule/{entry_id}",
        json=body,
    )
    assert response.status_code == 201, response.text
    return response.json()


def _free_session(api, **body):
    body.setdefault("client_id", str(uuid.uuid4()))
    response = api.client.post(f"{PREFIX}/sessions", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def _add_exercise(api, session_id, **body):
    body.setdefault("operation_key", str(uuid.uuid4()))
    response = api.client.post(
        f"{PREFIX}/sessions/{session_id}/exercises", json=body
    )
    assert response.status_code == 201, response.text
    return response.json()


def _add_set(api, session_id, exercise_id, **body):
    body.setdefault("operation_key", str(uuid.uuid4()))
    payload = {
        "set_type": "working",
        "target_reps_min": 8,
        "target_reps_max": 10,
        "target_weight": 60,
    }
    payload.update(body)
    response = api.client.post(
        f"{PREFIX}/sessions/{session_id}/exercises/{exercise_id}/sets",
        json=payload,
    )
    assert response.status_code == 201, response.text
    return response.json()


def _patch_set(api, session_id, set_id, **body):
    return api.client.patch(
        f"{PREFIX}/sessions/{session_id}/sets/{set_id}", json=body
    )


def _complete(api, session_id, set_id, **body):
    return api.client.post(
        f"{PREFIX}/sessions/{session_id}/sets/{set_id}/complete",
        json=body if body else None,
    )


def _setup_scheduled_plan(api):
    program = _program(api)
    week = _week(api, program["id"], 1)
    template = _template(api)
    bench = _system_exercise(api, "Bench Press")
    squat = _system_exercise(api, "Back Squat")
    first = _template_exercise(api, template["id"], bench["id"])
    second = _template_exercise(api, template["id"], squat["id"])
    _template_set(api, template["id"], first["id"], target_weight=60)
    _template_set(
        api, template["id"], second["id"], target_weight=100,
        target_reps_min=5, target_reps_max=5,
    )
    schedule = _schedule(
        api, program["id"], week["id"],
        [{"day_of_week": 1, "template_id": template["id"], "title": "Push"}],
    )
    return program, week, template, first, second, schedule[0]


def test_session_from_weekly_snapshot_is_independent(api):
    program, week, template, first, second, entry = _setup_scheduled_plan(api)
    session = _session_from_schedule(
        api, program["id"], week["id"], entry["id"],
        name="Monday Push", client_id=str(uuid.uuid4()),
    )
    assert session["status"] == "in_progress"
    assert session["name"] == "Monday Push"
    assert session["program_id"] == program["id"]
    assert session["program_week_id"] == week["id"]
    assert session["template_id"] == template["id"]
    assert session["exercise_count"] == 2
    assert session["planned_sets"] == 2
    assert session["completed_sets"] == 0
    assert session["exercises"][0]["exercise_name"] == "Bench Press"
    assert session["exercises"][0]["sets"][0]["target_weight"] == 60

    # Editing/deleting the source template does not mutate the session.
    template_detail = api.client.get(
        f"{PREFIX}/templates/{template['id']}"
    ).json()
    template_set_id = template_detail["exercises"][0]["sets"][0]["id"]
    api.client.patch(
        f"{PREFIX}/templates/{template['id']}/exercises/{first['id']}/sets/"
        f"{template_set_id}",
        json={"target_weight": 90},
    )
    api.client.delete(f"{PREFIX}/templates/{template['id']}")
    stored = api.client.get(f"{PREFIX}/sessions/{session['id']}").json()
    assert stored["exercises"][0]["sets"][0]["target_weight"] == 60
    assert stored["template_id"] is None


def test_free_workout_results_completion_and_finish(api):
    session = _free_session(api, name="Free", client_id=str(uuid.uuid4()))
    exercise = _add_exercise(api, session["id"], name="Custom movement")
    first = _add_set(
        api, session["id"], exercise["id"],
        target_weight=50, target_reps_min=5, target_reps_max=8,
    )
    second = _add_set(
        api, session["id"], exercise["id"],
        set_number=2, target_weight=50,
    )

    patched = _patch_set(
        api, session["id"], first["id"],
        actual_weight=52.5, actual_reps=8, actual_rir=2, actual_rpe=8,
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["actual_weight"] == 52.5
    assert patched.json()["actual_rir"] == 2
    assert patched.json()["actual_rpe"] == 8

    completed = _complete(api, session["id"], first["id"])
    assert completed.status_code == 200, completed.text
    assert completed.json()["completed"] is True
    assert completed.json()["completed_at"] is not None

    # Completing again is idempotent and preserves the recorded result.
    again = _complete(api, session["id"], first["id"])
    assert again.status_code == 200
    assert again.json()["id"] == first["id"]
    assert again.json()["actual_weight"] == 52.5

    uncompleted = api.client.post(
        f"{PREFIX}/sessions/{session['id']}/sets/{first['id']}/uncomplete"
    )
    assert uncompleted.status_code == 200
    assert uncompleted.json()["completed"] is False
    assert uncompleted.json()["completed_at"] is None
    assert uncompleted.json()["actual_reps"] == 8

    # Finish allows an unfinished second set and does not auto-complete it.
    finished = api.client.post(f"{PREFIX}/sessions/{session['id']}/finish")
    assert finished.status_code == 200, finished.text
    body = finished.json()
    assert body["status"] == "completed"
    assert body["finished_at"] is not None
    assert body["duration_seconds"] is not None
    assert body["completed_sets"] == 0
    assert _complete(api, session["id"], second["id"]).status_code == 409


def test_complete_endpoint_requires_actual_reps_and_validates_ranges(api):
    session = _free_session(api)
    exercise = _add_exercise(api, session["id"], name="Test")
    item = _add_set(api, session["id"], exercise["id"])
    assert _complete(api, session["id"], item["id"]).status_code == 422
    for body in (
        {"actual_reps": -1},
        {"actual_reps": 101},
        {"actual_reps": 8, "actual_weight": -1},
        {"actual_reps": 8, "actual_rir": 11},
        {"actual_reps": 8, "actual_rpe": 0},
    ):
        assert _patch_set(api, session["id"], item["id"], **body).status_code == 422
    completed = _complete(
        api, session["id"], item["id"],
        actual_reps=8, actual_weight=60, actual_rir=1,
    )
    assert completed.status_code == 200, completed.text
    assert completed.json()["actual_reps"] == 8


def test_session_history_and_recovery(api):
    finished = _free_session(api, name="Finished")
    api.client.post(f"{PREFIX}/sessions/{finished['id']}/finish")
    abandoned = _free_session(api, name="Abandoned")
    api.client.post(f"{PREFIX}/sessions/{abandoned['id']}/abandon")
    running = _free_session(api, name="Running")
    active = api.client.get(f"{PREFIX}/sessions/active")
    assert active.status_code == 200
    assert active.json()["id"] == running["id"]

    completed = api.client.get(f"{PREFIX}/sessions")
    assert completed.status_code == 200
    names = {row["name"] for row in completed.json()["items"]}
    assert "Finished" in names and "Abandoned" not in names and "Running" not in names

    all_rows = api.client.get(
        f"{PREFIX}/sessions", params={"status": "all", "limit": 100}
    ).json()
    assert {"Finished", "Abandoned", "Running"} <= {
        row["name"] for row in all_rows["items"]
    }
    abandoned_rows = api.client.get(
        f"{PREFIX}/sessions", params={"status": "abandoned"}
    ).json()
    assert [row["name"] for row in abandoned_rows["items"]] == ["Abandoned"]

    # Finishing clears the active-session recovery endpoint.
    active_after = api.client.get(f"{PREFIX}/sessions/active")
    assert active_after.status_code == 200
    assert active_after.json()["id"] == running["id"]
    api.client.post(f"{PREFIX}/sessions/{running['id']}/finish")
    assert api.client.get(f"{PREFIX}/sessions/active").json() is None


def test_client_id_idempotency_for_free_and_scheduled_sessions(api):
    client_id = str(uuid.uuid4())
    first = _free_session(api, name="Retry", client_id=client_id)
    second = _free_session(api, name="Retry", client_id=client_id)
    assert first["id"] == second["id"]
    assert api.client.get(f"{PREFIX}/sessions?status=all").json()["items"]
    api.client.post(f"{PREFIX}/sessions/{first['id']}/finish")

    program, week, _template_row, _first, _second, entry = _setup_scheduled_plan(api)
    scheduled_client = str(uuid.uuid4())
    one = _session_from_schedule(
        api, program["id"], week["id"], entry["id"], client_id=scheduled_client
    )
    two = _session_from_schedule(
        api, program["id"], week["id"], entry["id"], client_id=scheduled_client
    )
    assert one["id"] == two["id"]


def test_sessions_are_isolated_between_users(api):
    program, week, template, first, second, entry = _setup_scheduled_plan(api)
    session = _session_from_schedule(api, program["id"], week["id"], entry["id"])
    exercise = session["exercises"][0]
    item = exercise["sets"][0]
    api.holder["user"] = api.user2
    try:
        assert api.client.get(f"{PREFIX}/sessions/{session['id']}").status_code == 404
        assert api.client.patch(
            f"{PREFIX}/sessions/{session['id']}", json={"name": "Stolen"}
        ).status_code == 404
        assert api.client.post(
            f"{PREFIX}/sessions/{session['id']}/finish"
        ).status_code == 404
        assert api.client.post(
            f"{PREFIX}/sessions/{session['id']}/exercises",
            json={"name": "Stolen", "operation_key": str(uuid.uuid4())},
        ).status_code == 404
        assert api.client.patch(
            f"{PREFIX}/sessions/{session['id']}/sets/{item['id']}",
            json={"actual_reps": 1},
        ).status_code == 404
        assert api.client.post(
            f"{PREFIX}/sessions/{session['id']}/sets/{item['id']}/complete",
            json={"actual_reps": 1},
        ).status_code == 404
        assert api.client.post(
            f"{PREFIX}/sessions/from-schedule/{program['id']}/weeks/"
            f"{week['id']}/schedule/{entry['id']}",
            json={"client_id": str(uuid.uuid4())},
        ).status_code == 404
        assert api.client.post(
            f"{PREFIX}/sessions/from-template/{template['id']}",
            json={"client_id": str(uuid.uuid4())},
        ).status_code == 404
        assert api.client.post(
            f"{PREFIX}/sessions/from-template/{template['id']}",
            json={"client_id": str(uuid.uuid4())},
        ).status_code == 404
        assert api.client.get(f"{PREFIX}/sessions/{session['id']}").status_code == 404
    finally:
        api.holder["user"] = api.user1


def test_session_history_survives_plan_deletion(api):
    program, week, template, first, second, entry = _setup_scheduled_plan(api)
    session = _session_from_schedule(api, program["id"], week["id"], entry["id"])
    assert api.client.delete(f"{PREFIX}/programs/{program['id']}").status_code == 204
    assert api.client.delete(f"{PREFIX}/templates/{template['id']}").status_code == 204

    stored = api.client.get(f"{PREFIX}/sessions/{session['id']}")
    assert stored.status_code == 200
    body = stored.json()
    assert body["program_id"] is None
    assert body["program_week_id"] is None
    assert body["template_id"] is None
    assert [row["exercise_name"] for row in body["exercises"]] == [
        "Bench Press", "Back Squat"
    ]


def test_session_patch_and_abandon_state_rules(api):
    session = _free_session(api, name="State")
    patched = api.client.patch(
        f"{PREFIX}/sessions/{session['id']}",
        json={"name": "Renamed", "notes": "Note"},
    )
    assert patched.status_code == 200
    assert patched.json()["name"] == "Renamed"
    assert patched.json()["notes"] == "Note"

    assert api.client.post(f"{PREFIX}/sessions/{session['id']}/abandon").status_code == 200
    assert api.client.post(f"{PREFIX}/sessions/{session['id']}/finish").status_code == 409
    assert api.client.post(f"{PREFIX}/sessions/{session['id']}/abandon").status_code == 200
    assert api.client.post(
        f"{PREFIX}/sessions/{session['id']}/exercises",
        json={"name": "Late", "operation_key": str(uuid.uuid4())},
    ).status_code == 409


def test_session_idempotency_is_bound_to_operation_and_payload(api):
    key = str(uuid.uuid4())
    first = _free_session(api, name="Bound", client_id=key)
    repeated = _free_session(api, name="Bound", client_id=key)
    assert first["id"] == repeated["id"]

    mismatch = api.client.post(
        f"{PREFIX}/sessions",
        json={"name": "Different", "client_id": key},
    )
    assert mismatch.status_code == 409

    template = _template(api)
    different_endpoint = api.client.post(
        f"{PREFIX}/sessions/from-template/{template['id']}",
        json={"name": "Bound", "client_id": key},
    )
    assert different_endpoint.status_code == 409

    # Resource validation happens before replay.
    missing_template = api.client.post(
        f"{PREFIX}/sessions/from-template/999999999",
        json={"name": "Bound", "client_id": key},
    )
    assert missing_template.status_code == 404


def test_one_active_session_per_user_and_recovery(api):
    first = _free_session(api, name="First")
    second = api.client.post(
        f"{PREFIX}/sessions",
        json={"name": "Second", "client_id": str(uuid.uuid4())},
    )
    assert second.status_code == 409
    active = api.client.get(f"{PREFIX}/sessions/active")
    assert active.status_code == 200
    assert active.json()["id"] == first["id"]

    api.client.post(f"{PREFIX}/sessions/{first['id']}/finish")
    third = _free_session(api, name="Third")
    assert api.client.get(f"{PREFIX}/sessions/active").json()["id"] == third["id"]


def test_child_creation_idempotency_and_payload_binding(api):
    session = _free_session(api)
    exercise_key = str(uuid.uuid4())
    first = api.client.post(
        f"{PREFIX}/sessions/{session['id']}/exercises",
        json={"name": "Movement", "operation_key": exercise_key},
    )
    assert first.status_code == 201, first.text
    repeated = api.client.post(
        f"{PREFIX}/sessions/{session['id']}/exercises",
        json={"name": "Movement", "operation_key": exercise_key},
    )
    assert repeated.status_code == 201, repeated.text
    assert repeated.json()["id"] == first.json()["id"]
    assert len(
        api.client.get(f"{PREFIX}/sessions/{session['id']}").json()["exercises"]
    ) == 1
    mismatch = api.client.post(
        f"{PREFIX}/sessions/{session['id']}/exercises",
        json={"name": "Other", "operation_key": exercise_key},
    )
    assert mismatch.status_code == 409

    set_key = str(uuid.uuid4())
    set_payload = {
        "operation_key": set_key,
        "target_reps_min": 8,
        "target_reps_max": 10,
        "target_weight": 60,
    }
    one = api.client.post(
        f"{PREFIX}/sessions/{session['id']}/exercises/{first.json()['id']}/sets",
        json=set_payload,
    )
    assert one.status_code == 201, one.text
    two = api.client.post(
        f"{PREFIX}/sessions/{session['id']}/exercises/{first.json()['id']}/sets",
        json=set_payload,
    )
    assert two.status_code == 201, two.text
    assert two.json()["id"] == one.json()["id"]
    detail = api.client.get(f"{PREFIX}/sessions/{session['id']}").json()
    assert len(detail["exercises"][0]["sets"]) == 1
    assert len(detail["exercises"]) == 1
    conflicting = api.client.post(
        f"{PREFIX}/sessions/{session['id']}/exercises/{first.json()['id']}/sets",
        json={**set_payload, "target_weight": 70},
    )
    assert conflicting.status_code == 409


def test_actual_patch_cannot_change_target_plan(api):
    session = _free_session(api)
    exercise = _add_exercise(api, session["id"], name="Plan")
    item = _add_set(
        api, session["id"], exercise["id"],
        target_weight=60, target_reps_min=8, target_reps_max=10,
    )
    for payload in (
        {"target_weight": 90},
        {"target_reps_min": 1},
        {"target_reps_max": 20},
        {"set_number": 9},
        {"set_type": "drop"},
        {"rest_seconds": 5},
    ):
        response = _patch_set(api, session["id"], item["id"], **payload)
        assert response.status_code == 422, (payload, response.text)

    mixed = _patch_set(
        api, session["id"], item["id"],
        actual_reps=8, target_weight=99,
    )
    assert mixed.status_code == 422
    stored = api.client.get(f"{PREFIX}/sessions/{session['id']}").json()
    set_row = stored["exercises"][0]["sets"][0]
    assert set_row["target_weight"] == 60
    assert set_row["actual_reps"] is None

    ok = _patch_set(
        api, session["id"], item["id"],
        actual_reps=8, actual_weight=61.5, actual_rir=2, actual_rpe=8,
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["actual_reps"] == 8


def test_exercise_status_tracks_set_composition(api):
    session = _free_session(api)
    exercise = _add_exercise(api, session["id"], name="Status")
    first = _add_set(api, session["id"], exercise["id"])
    second = _add_set(api, session["id"], exercise["id"], set_number=2)

    assert _complete(api, session["id"], first["id"], actual_reps=8).status_code == 200
    assert _complete(api, session["id"], second["id"], actual_reps=8).status_code == 200
    state = api.client.get(f"{PREFIX}/sessions/{session['id']}").json()
    assert state["exercises"][0]["status"] == "completed"

    third = _add_set(api, session["id"], exercise["id"], set_number=3)
    state = api.client.get(f"{PREFIX}/sessions/{session['id']}").json()
    assert state["exercises"][0]["status"] == "pending"

    assert api.client.delete(
        f"{PREFIX}/sessions/{session['id']}/sets/{third['id']}"
    ).status_code == 204
    state = api.client.get(f"{PREFIX}/sessions/{session['id']}").json()
    assert state["exercises"][0]["status"] == "completed"
    assert len(state["exercises"][0]["sets"]) == 2

    for item in (first, second):
        assert api.client.delete(
            f"{PREFIX}/sessions/{session['id']}/sets/{item['id']}"
        ).status_code == 204
    state = api.client.get(f"{PREFIX}/sessions/{session['id']}").json()
    assert state["exercises"][0]["status"] == "pending"
    assert state["exercises"][0]["sets"] == []


def _run_create(api, user, body, barrier):
    session = api.Session()
    try:
        current = session.get(User, user.id)
        barrier.wait(timeout=10)
        return create_free_session(body, db=session, user=current)
    except Exception as error:  # noqa: BLE001
        return error
    finally:
        session.close()


def test_concurrent_session_creation_is_consistent(api):
    shared_key = str(uuid.uuid4())
    barrier = threading.Barrier(2)
    bodies = [
        SessionInput(name="Concurrent", client_id=shared_key),
        SessionInput(name="Concurrent", client_id=shared_key),
    ]
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = [
            pool.submit(_run_create, api, api.user1, body, barrier)
            for body in bodies
        ]
        shared = [future.result() for future in results]
    assert not [item for item in shared if isinstance(item, Exception)]
    assert shared[0]["id"] == shared[1]["id"]
    assert len(
        api.client.get(
            f"{PREFIX}/sessions", params={"status": "in_progress"}
        ).json()["items"]
    ) == 1

    barrier = threading.Barrier(2)
    bodies = [
        SessionInput(name="One", client_id=str(uuid.uuid4())),
        SessionInput(name="Two", client_id=str(uuid.uuid4())),
    ]
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = [
            pool.submit(_run_create, api, api.user2, body, barrier)
            for body in bodies
        ]
        different = [future.result() for future in results]
    successes = [item for item in different if not isinstance(item, Exception)]
    failures = [item for item in different if isinstance(item, Exception)]
    assert len(successes) == 1
    assert len(failures) == 1
    assert failures[0].status_code == 409


def test_completed_session_metadata_is_editable_but_children_are_not(api):
    session = _free_session(api)
    api.client.post(f"{PREFIX}/sessions/{session['id']}/finish")
    patched = api.client.patch(
        f"{PREFIX}/sessions/{session['id']}",
        json={"name": "History name", "notes": "Post-finish note"},
    )
    assert patched.status_code == 200
    assert patched.json()["name"] == "History name"
    assert patched.json()["notes"] == "Post-finish note"

    assert api.client.post(
        f"{PREFIX}/sessions/{session['id']}/exercises",
        json={"name": "Late", "operation_key": str(uuid.uuid4())},
    ).status_code == 409

