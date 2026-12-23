"""Workout sessions: snapshots, actual results, completion and history."""

from contextlib import contextmanager
from datetime import date, datetime, time, timedelta, timezone
import hashlib
import json
import threading
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import Field, field_validator
from sqlalchemy import and_, case, func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from app.database import get_db
from app.dependencies.auth import current_user
from app.models.models import (
    ProgramScheduleEntry,
    ProgramWeek,
    ScheduleEntryExercise,
    User,
    WorkoutProgram,
    WorkoutSession,
    WorkoutSessionExercise,
    WorkoutSessionSet,
    WorkoutTemplate,
)

from .common import (
    SET_TYPES,
    StrictModel,
    clean_name,
    clean_optional,
    commit_or_conflict,
    get_exercise,
    get_program,
    get_template,
    get_week,
    lock_week_for_update,
)
from .schemas import (
    SessionExerciseOut,
    SessionListOut,
    SessionOut,
    SessionOverviewSummaryOut,
    SessionPreviousResultsOut,
    SessionSetOut,
    SessionSummaryOut,
)

router = APIRouter()

SESSION_STATUSES = frozenset({"in_progress", "completed", "abandoned"})

_SESSION_LOCKS: dict[int, threading.RLock] = {}
_SESSION_LOCKS_GUARD = threading.Lock()


def _session_lock(session_id: int) -> threading.RLock:
    with _SESSION_LOCKS_GUARD:
        return _SESSION_LOCKS.setdefault(session_id, threading.RLock())


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def _session_options():
    return [
        selectinload(WorkoutSession.exercises).selectinload(
            WorkoutSessionExercise.sets
        )
    ]


def get_session(
    db: Session, user: User, session_id: int, *, detail: bool = True
) -> WorkoutSession:
    query = db.query(WorkoutSession).filter(
        WorkoutSession.id == session_id,
        WorkoutSession.user_id == user.id,
    )
    if detail:
        query = query.options(*_session_options())
    session = query.first()
    if session is None:
        raise HTTPException(404, "Workout session not found")
    return session


@contextmanager
def lock_session_for_update(db: Session, user: User, session_id: int):
    with _session_lock(session_id):
        db.expire_all()
        session = (
            db.query(WorkoutSession)
            .filter(
                WorkoutSession.id == session_id,
                WorkoutSession.user_id == user.id,
            )
            .with_for_update()
            .first()
        )
        if session is None:
            raise HTTPException(404, "Workout session not found")
        yield session


def get_session_exercise(
    db: Session, user: User, session_id: int, exercise_row_id: int
) -> WorkoutSessionExercise:
    row = (
        db.query(WorkoutSessionExercise)
        .join(
            WorkoutSession,
            WorkoutSessionExercise.session_id == WorkoutSession.id,
        )
        .filter(
            WorkoutSessionExercise.id == exercise_row_id,
            WorkoutSessionExercise.session_id == session_id,
            WorkoutSession.user_id == user.id,
        )
        .first()
    )
    if row is None:
        raise HTTPException(404, "Session exercise not found")
    return row


def get_session_set(
    db: Session, user: User, session_id: int, set_id: int
) -> WorkoutSessionSet:
    row = (
        db.query(WorkoutSessionSet)
        .join(
            WorkoutSessionExercise,
            WorkoutSessionSet.session_exercise_id == WorkoutSessionExercise.id,
        )
        .join(
            WorkoutSession,
            WorkoutSessionExercise.session_id == WorkoutSession.id,
        )
        .filter(
            WorkoutSessionSet.id == set_id,
            WorkoutSessionExercise.session_id == session_id,
            WorkoutSession.user_id == user.id,
        )
        .first()
    )
    if row is None:
        raise HTTPException(404, "Session set not found")
    return row


def session_set_out(row: WorkoutSessionSet) -> dict:
    return {
        "id": row.id,
        "set_number": row.set_number,
        "set_type": row.set_type,
        "target_reps_min": row.target_reps_min,
        "target_reps_max": row.target_reps_max,
        "target_weight": row.target_weight,
        "target_rir": row.target_rir,
        "target_rpe": row.target_rpe,
        "actual_reps": row.actual_reps,
        "actual_weight": row.actual_weight,
        "actual_rir": row.actual_rir,
        "actual_rpe": row.actual_rpe,
        "completed": row.completed,
        "completed_at": _utc(row.completed_at) if row.completed_at else None,
        "rest_seconds": row.rest_seconds,
        "notes": row.notes,
    }


def session_exercise_out(row: WorkoutSessionExercise) -> dict:
    return {
        "id": row.id,
        "source_exercise_id": row.source_exercise_id,
        "exercise_name": row.exercise_name_snapshot,
        "sort_order": row.sort_order,
        "notes": row.notes,
        "status": row.status,
        "sets": [
            session_set_out(item)
            for item in sorted(row.sets, key=lambda item: item.set_number)
        ],
    }


def _volumes(sets: list[WorkoutSessionSet]) -> dict:
    working = [row for row in sets if row.set_type != "warmup"]
    completed_working = [row for row in working if row.completed]
    planned_known = [
        row
        for row in working
        if row.target_weight is not None and row.target_reps_min is not None
    ]
    actual_known = [
        row
        for row in completed_working
        if row.actual_weight is not None and row.actual_reps is not None
    ]
    return {
        "planned_sets": len(sets),
        "working_sets": len(working),
        "completed_sets": len(completed_working),
        "planned_volume": sum(
            row.target_weight * row.target_reps_min for row in planned_known
        ),
        "actual_volume": sum(
            row.actual_weight * row.actual_reps for row in actual_known
        ),
        "unknown_planned_sets": len(working) - len(planned_known),
        "unknown_actual_sets": len(completed_working) - len(actual_known),
    }


def session_summary_out(row: WorkoutSession) -> dict:
    exercises = list(row.exercises)
    all_sets = [item for exercise in exercises for item in exercise.sets]
    return {
        "id": row.id,
        "name": row.name,
        "status": row.status,
        "program_id": row.program_id,
        "program_week_id": row.program_week_id,
        "template_id": row.template_id,
        "started_at": _utc(row.started_at),
        "finished_at": _utc(row.finished_at) if row.finished_at else None,
        "duration_seconds": row.duration_seconds,
        "notes": row.notes,
        "exercise_count": len(exercises),
        **_volumes(all_sets),
        "created_at": _utc(row.created_at),
        "updated_at": _utc(row.updated_at),
    }


def session_out(row: WorkoutSession) -> dict:
    data = session_summary_out(row)
    data["exercises"] = [
        session_exercise_out(item)
        for item in sorted(
            row.exercises, key=lambda item: (item.sort_order, item.id)
        )
    ]
    return data


def _reload_session(db: Session, user: User, session_id: int) -> dict:
    db.expire_all()
    return session_out(get_session(db, user, session_id, detail=True))


def _recompute_exercise_status(
    db: Session, exercise: WorkoutSessionExercise
) -> None:
    rows = (
        db.query(WorkoutSessionSet)
        .filter(WorkoutSessionSet.session_exercise_id == exercise.id)
        .all()
    )
    exercise.status = (
        "completed"
        if rows and all(item.completed for item in rows)
        else "pending"
    )


def _next_exercise_order(db: Session, session_id: int) -> int:
    highest = (
        db.query(func.max(WorkoutSessionExercise.sort_order))
        .filter(WorkoutSessionExercise.session_id == session_id)
        .scalar()
    )
    return (highest or 0) + 1


def _next_set_number(db: Session, exercise_id: int) -> int:
    highest = (
        db.query(func.max(WorkoutSessionSet.set_number))
        .filter(WorkoutSessionSet.session_exercise_id == exercise_id)
        .scalar()
    )
    return (highest or 0) + 1


def _find_exercise_by_operation(
    db: Session, session_id: int, operation_key: str
) -> WorkoutSessionExercise | None:
    return (
        db.query(WorkoutSessionExercise)
        .filter(
            WorkoutSessionExercise.session_id == session_id,
            WorkoutSessionExercise.operation_key == operation_key,
        )
        .first()
    )


def _find_set_by_operation(
    db: Session, exercise_id: int, operation_key: str
) -> WorkoutSessionSet | None:
    return (
        db.query(WorkoutSessionSet)
        .filter(
            WorkoutSessionSet.session_exercise_id == exercise_id,
            WorkoutSessionSet.operation_key == operation_key,
        )
        .first()
    )


def _assert_operation_replay(existing, fingerprint: str) -> None:
    if existing.operation_fingerprint is None:
        return
    if existing.operation_fingerprint != fingerprint:
        raise HTTPException(
            409,
            "This operation key was already used for a different request",
        )


class SessionInput(StrictModel):
    name: str | None = Field(default=None, max_length=120)
    notes: str | None = Field(default=None, max_length=4000)
    client_id: UUID


class SessionFromTemplateInput(SessionInput):
    program_id: int | None = Field(default=None, ge=1)
    program_week_id: int | None = Field(default=None, ge=1)


class SessionFromScheduleInput(SessionInput):
    pass


class SessionPatch(StrictModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    notes: str | None = Field(default=None, max_length=4000)

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str | None) -> str | None:
        return clean_name(value) if value is not None else None


class SessionExerciseInput(StrictModel):
    operation_key: UUID
    exercise_id: int | None = Field(default=None, ge=1)
    name: str | None = Field(default=None, max_length=120)
    sort_order: int | None = Field(default=None, ge=0, le=100000)
    notes: str | None = Field(default=None, max_length=4000)


class SessionExercisePatch(StrictModel):
    exercise_id: int | None = Field(default=None, ge=1)
    name: str | None = Field(default=None, min_length=1, max_length=120)
    sort_order: int | None = Field(default=None, ge=0, le=100000)
    notes: str | None = Field(default=None, max_length=4000)

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str | None) -> str | None:
        return clean_name(value) if value is not None else None


class SessionExerciseReorder(StrictModel):
    exercise_ids: list[int] = Field(min_length=1, max_length=100)


class SessionSetInput(StrictModel):
    operation_key: UUID
    set_number: int | None = Field(default=None, ge=1, le=100)
    set_type: str = Field(default="working", max_length=10)
    target_reps_min: int | None = Field(default=None, ge=1, le=100)
    target_reps_max: int | None = Field(default=None, ge=1, le=100)
    target_weight: float | None = Field(default=None, ge=0, le=1000)
    target_rir: int | None = Field(default=None, ge=0, le=10)
    target_rpe: float | None = Field(default=None, ge=1, le=10)
    actual_reps: int | None = Field(default=None, ge=0, le=100)
    actual_weight: float | None = Field(default=None, ge=0, le=1000)
    actual_rir: int | None = Field(default=None, ge=0, le=10)
    actual_rpe: float | None = Field(default=None, ge=1, le=10)
    rest_seconds: int | None = Field(default=None, ge=0, le=3600)
    notes: str | None = Field(default=None, max_length=4000)

    @field_validator("set_type")
    @classmethod
    def validate_type(cls, value: str) -> str:
        if value not in SET_TYPES:
            raise ValueError("Invalid set_type")
        return value


class SessionSetPatch(StrictModel):
    actual_reps: int | None = Field(default=None, ge=0, le=100)
    actual_weight: float | None = Field(default=None, ge=0, le=1000)
    actual_rir: int | None = Field(default=None, ge=0, le=10)
    actual_rpe: float | None = Field(default=None, ge=1, le=10)
    notes: str | None = Field(default=None, max_length=4000)


class SessionCompleteInput(StrictModel):
    actual_reps: int | None = Field(default=None, ge=0, le=100)
    actual_weight: float | None = Field(default=None, ge=0, le=1000)
    actual_rir: int | None = Field(default=None, ge=0, le=10)
    actual_rpe: float | None = Field(default=None, ge=1, le=10)


def _validate_target_range(low, high):
    if low is not None and high is not None and low > high:
        raise HTTPException(
            422, "target_reps_min cannot be greater than target_reps_max"
        )


def _assert_in_progress(session: WorkoutSession) -> None:
    if session.status != "in_progress":
        raise HTTPException(409, "Workout session is not in progress")


def _client_id(value: UUID | None) -> str | None:
    return str(value) if value is not None else None


def _find_client_session(
    db: Session, user: User, client_id: str | None
) -> WorkoutSession | None:
    if client_id is None:
        return None
    return (
        db.query(WorkoutSession)
        .options(*_session_options())
        .filter(
            WorkoutSession.user_id == user.id,
            WorkoutSession.client_id == client_id,
        )
        .first()
    )


def _fingerprint(operation: str, payload: dict) -> str:
    canonical = json.dumps(
        {"operation": operation, "payload": payload},
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _assert_replay(existing: WorkoutSession, fingerprint: str) -> None:
    if existing.client_fingerprint is None:
        # Legacy rows created before fingerprinting cannot be verified; return
        # the existing session rather than destroying history.
        return
    if existing.client_fingerprint != fingerprint:
        raise HTTPException(
            409,
            "This client_id was already used for a different workout request",
        )


def _active_for_user(db: Session, user: User) -> WorkoutSession | None:
    return (
        db.query(WorkoutSession)
        .filter(
            WorkoutSession.user_id == user.id,
            WorkoutSession.status == "in_progress",
        )
        .order_by(WorkoutSession.started_at.desc(), WorkoutSession.id.desc())
        .first()
    )


def _assert_no_other_active(
    db: Session,
    user: User,
    client_id: str | None,
    fingerprint: str,
) -> WorkoutSession | None:
    active = _active_for_user(db, user)
    if active is None:
        return None
    existing = _find_client_session(db, user, client_id)
    if existing is not None:
        _assert_replay(existing, fingerprint)
        return existing
    raise HTTPException(
        409,
        "An active workout session already exists. Finish or abandon it first.",
    )


def _commit_created_session(
    db: Session,
    user: User,
    session: WorkoutSession,
    fingerprint: str,
) -> WorkoutSession | None:
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        db.expire_all()
        existing = _find_client_session(db, user, session.client_id)
        if existing is not None:
            _assert_replay(existing, fingerprint)
            return existing
        if _active_for_user(db, user) is not None:
            raise HTTPException(
                409,
                "An active workout session already exists. Finish or abandon it first.",
            ) from None
        raise HTTPException(409, "Could not create the workout session") from None
    return None


def _resolve_rest_seconds(
    set_rest: int | None, exercise_rest: int | None
) -> int | None:
    return set_rest if set_rest is not None else exercise_rest


def empty_previous_result(exercise_id: int | None) -> dict:
    return {
        "exercise_id": exercise_id,
        "previous_session_id": None,
        "previous_session_name": None,
        "previous_session_date": None,
        "sets": [],
    }


def get_previous_results_for_exercises(
    db: Session,
    user: User,
    exercise_ids: list[int],
    *,
    exclude_session_id: int | None = None,
) -> dict[int, dict]:
    """Fetch the latest completed session's sets for each exercise_id in O(1) SQL queries."""
    unique_ids = sorted({int(ex_id) for ex_id in exercise_ids if ex_id is not None})
    if not unique_ids:
        return {}

    ranked = (
        db.query(
            WorkoutSessionExercise.id.label("session_exercise_id"),
            WorkoutSessionExercise.source_exercise_id.label("exercise_id"),
            WorkoutSession.id.label("previous_session_id"),
            WorkoutSession.name.label("previous_session_name"),
            WorkoutSession.started_at.label("previous_session_date"),
            func.row_number()
            .over(
                partition_by=WorkoutSessionExercise.source_exercise_id,
                order_by=(
                    WorkoutSession.started_at.desc(),
                    WorkoutSession.id.desc(),
                    WorkoutSessionExercise.sort_order.desc(),
                    WorkoutSessionExercise.id.desc(),
                ),
            )
            .label("rn"),
        )
        .join(
            WorkoutSession,
            WorkoutSessionExercise.session_id == WorkoutSession.id,
        )
        .filter(
            WorkoutSession.user_id == user.id,
            WorkoutSession.status == "completed",
            WorkoutSessionExercise.source_exercise_id.in_(unique_ids),
        )
    )
    if exclude_session_id is not None:
        ranked = ranked.filter(WorkoutSession.id != exclude_session_id)

    ranked_subq = ranked.subquery()
    latest_rows = (
        db.query(ranked_subq)
        .filter(ranked_subq.c.rn == 1)
        .all()
    )
    if not latest_rows:
        return {}

    matched_exercise_ids = [row.session_exercise_id for row in latest_rows]
    set_rows = (
        db.query(WorkoutSessionSet)
        .filter(WorkoutSessionSet.session_exercise_id.in_(matched_exercise_ids))
        .order_by(
            WorkoutSessionSet.session_exercise_id.asc(),
            WorkoutSessionSet.set_number.asc(),
            WorkoutSessionSet.id.asc(),
        )
        .all()
    )
    sets_by_exercise: dict[int, list[dict]] = {}
    for s in set_rows:
        sets_by_exercise.setdefault(s.session_exercise_id, []).append(
            {
                "set_number": s.set_number,
                "set_type": s.set_type,
                "actual_weight": s.actual_weight,
                "actual_reps": s.actual_reps,
                "actual_rir": s.actual_rir,
                "actual_rpe": s.actual_rpe,
                "completed": s.completed,
                "completed_at": _utc(s.completed_at) if s.completed_at else None,
            }
        )

    results: dict[int, dict] = {}
    for row in latest_rows:
        results[row.exercise_id] = {
            "exercise_id": row.exercise_id,
            "previous_session_id": row.previous_session_id,
            "previous_session_name": row.previous_session_name,
            "previous_session_date": _utc(row.previous_session_date),
            "sets": sets_by_exercise.get(row.session_exercise_id, []),
        }
    return results


def _copy_schedule_entry(
    db: Session, session: WorkoutSession, entry: ProgramScheduleEntry
) -> None:
    for source in sorted(entry.exercises, key=lambda item: (item.sort_order, item.id)):
        row = WorkoutSessionExercise(
            session_id=session.id,
            source_exercise_id=source.source_exercise_id,
            exercise_name_snapshot=source.exercise_name_snapshot,
            sort_order=source.sort_order,
            notes=source.notes,
            status="pending",
        )
        db.add(row)
        db.flush()
        for item in sorted(source.sets, key=lambda item: item.set_number):
            db.add(
                WorkoutSessionSet(
                    session_exercise_id=row.id,
                    set_number=item.set_number,
                    set_type=item.set_type,
                    target_reps_min=item.target_reps_min,
                    target_reps_max=item.target_reps_max,
                    target_weight=item.target_weight,
                    target_rir=item.target_rir,
                    target_rpe=item.target_rpe,
                    rest_seconds=_resolve_rest_seconds(
                        item.rest_seconds, source.rest_seconds
                    ),
                )
            )
    db.flush()


def _copy_template(
    db: Session, session: WorkoutSession, template: WorkoutTemplate
) -> None:
    for source in sorted(template.exercises, key=lambda item: (item.sort_order, item.id)):
        name = (
            source.exercise.name
            if source.exercise is not None
            else f"Exercise #{source.exercise_id}"
        )
        row = WorkoutSessionExercise(
            session_id=session.id,
            source_exercise_id=source.exercise_id,
            exercise_name_snapshot=name,
            sort_order=source.sort_order,
            notes=source.notes,
            status="pending",
        )
        db.add(row)
        db.flush()
        for item in sorted(source.sets, key=lambda item: item.set_number):
            db.add(
                WorkoutSessionSet(
                    session_exercise_id=row.id,
                    set_number=item.set_number,
                    set_type=item.set_type,
                    target_reps_min=item.target_reps_min,
                    target_reps_max=item.target_reps_max,
                    target_weight=item.target_weight,
                    target_rir=item.target_rir,
                    target_rpe=item.target_rpe,
                    rest_seconds=_resolve_rest_seconds(
                        item.rest_seconds, source.rest_seconds
                    ),
                )
            )
    db.flush()


@router.get("/sessions/active", response_model=SessionOut | None)
def active_session(
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    session = (
        db.query(WorkoutSession)
        .options(*_session_options())
        .filter(
            WorkoutSession.user_id == user.id,
            WorkoutSession.status == "in_progress",
        )
        .order_by(WorkoutSession.started_at.desc(), WorkoutSession.id.desc())
        .first()
    )
    return session_out(session) if session is not None else None


@router.get("/sessions/summary", response_model=SessionOverviewSummaryOut)
def get_sessions_summary(
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    completed_sessions = (
        db.query(func.count(WorkoutSession.id))
        .filter(
            WorkoutSession.user_id == user.id,
            WorkoutSession.status == "completed",
        )
        .scalar()
        or 0
    )
    if completed_sessions == 0:
        return {
            "completed_sessions": 0,
            "planned_working_sets": 0,
            "completed_working_sets": 0,
            "planned_volume": 0.0,
            "actual_volume": 0.0,
            "unknown_planned_sets": 0,
            "unknown_actual_sets": 0,
            "latest_completed": None,
        }

    agg = (
        db.query(
            func.count(WorkoutSessionSet.id).label("planned_working_sets"),
            func.coalesce(
                func.sum(
                    case((WorkoutSessionSet.completed.is_(True), 1), else_=0)
                ),
                0,
            ).label("completed_working_sets"),
            func.coalesce(
                func.sum(
                    case(
                        (
                            and_(
                                WorkoutSessionSet.target_weight.is_not(None),
                                WorkoutSessionSet.target_reps_min.is_not(None),
                            ),
                            WorkoutSessionSet.target_weight
                            * WorkoutSessionSet.target_reps_min,
                        ),
                        else_=0.0,
                    )
                ),
                0.0,
            ).label("planned_volume"),
            func.coalesce(
                func.sum(
                    case(
                        (
                            and_(
                                WorkoutSessionSet.completed.is_(True),
                                WorkoutSessionSet.actual_weight.is_not(None),
                                WorkoutSessionSet.actual_reps.is_not(None),
                            ),
                            WorkoutSessionSet.actual_weight
                            * WorkoutSessionSet.actual_reps,
                        ),
                        else_=0.0,
                    )
                ),
                0.0,
            ).label("actual_volume"),
            func.coalesce(
                func.sum(
                    case(
                        (
                            or_(
                                WorkoutSessionSet.target_weight.is_(None),
                                WorkoutSessionSet.target_reps_min.is_(None),
                            ),
                            1,
                        ),
                        else_=0,
                    )
                ),
                0,
            ).label("unknown_planned_sets"),
            func.coalesce(
                func.sum(
                    case(
                        (
                            and_(
                                WorkoutSessionSet.completed.is_(True),
                                or_(
                                    WorkoutSessionSet.actual_weight.is_(None),
                                    WorkoutSessionSet.actual_reps.is_(None),
                                ),
                            ),
                            1,
                        ),
                        else_=0,
                    )
                ),
                0,
            ).label("unknown_actual_sets"),
        )
        .select_from(WorkoutSessionSet)
        .join(
            WorkoutSessionExercise,
            WorkoutSessionSet.session_exercise_id == WorkoutSessionExercise.id,
        )
        .join(
            WorkoutSession,
            WorkoutSessionExercise.session_id == WorkoutSession.id,
        )
        .filter(
            WorkoutSession.user_id == user.id,
            WorkoutSession.status == "completed",
            WorkoutSessionSet.set_type != "warmup",
        )
        .one()
    )

    latest = (
        db.query(
            WorkoutSession.id,
            WorkoutSession.name,
            WorkoutSession.started_at,
            WorkoutSession.finished_at,
            WorkoutSession.duration_seconds,
        )
        .filter(
            WorkoutSession.user_id == user.id,
            WorkoutSession.status == "completed",
        )
        .order_by(WorkoutSession.started_at.desc(), WorkoutSession.id.desc())
        .first()
    )

    return {
        "completed_sessions": int(completed_sessions),
        "planned_working_sets": int(agg.planned_working_sets or 0),
        "completed_working_sets": int(agg.completed_working_sets or 0),
        "planned_volume": float(agg.planned_volume or 0.0),
        "actual_volume": float(agg.actual_volume or 0.0),
        "unknown_planned_sets": int(agg.unknown_planned_sets or 0),
        "unknown_actual_sets": int(agg.unknown_actual_sets or 0),
        "latest_completed": (
            {
                "id": latest.id,
                "name": latest.name,
                "started_at": _utc(latest.started_at),
                "finished_at": (
                    _utc(latest.finished_at) if latest.finished_at else None
                ),
                "duration_seconds": latest.duration_seconds,
            }
            if latest is not None
            else None
        ),
    }


@router.get("/sessions", response_model=SessionListOut)
def list_sessions(
    status: str = Query(
        default="completed",
        pattern="^(completed|abandoned|in_progress|all)$",
    ),
    program_id: int | None = Query(default=None, ge=1),
    date_from: date | None = None,
    date_to: date | None = None,
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0, le=100000),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    query = db.query(WorkoutSession).filter(WorkoutSession.user_id == user.id)
    if status != "all":
        query = query.filter(WorkoutSession.status == status)
    if program_id is not None:
        query = query.filter(WorkoutSession.program_id == program_id)
    if date_from is not None:
        query = query.filter(
            WorkoutSession.started_at
            >= datetime.combine(date_from, time.min, tzinfo=timezone.utc)
        )
    if date_to is not None:
        query = query.filter(
            WorkoutSession.started_at
            < datetime.combine(
                date_to + timedelta(days=1), time.min, tzinfo=timezone.utc
            )
        )
    rows = (
        query.options(*_session_options())
        .order_by(WorkoutSession.started_at.desc(), WorkoutSession.id.desc())
        .offset(offset)
        .limit(limit + 1)
        .all()
    )
    return {
        "items": [session_summary_out(row) for row in rows[:limit]],
        "limit": limit,
        "offset": offset,
        "has_more": len(rows) > limit,
    }


@router.post("/sessions", status_code=201, response_model=SessionOut)
def create_free_session(
    body: SessionInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    client_id = _client_id(body.client_id)
    name = clean_optional(body.name) or "Workout"
    notes = clean_optional(body.notes)
    fingerprint = _fingerprint("free", {"name": name, "notes": notes})
    existing = _find_client_session(db, user, client_id)
    if existing is not None:
        _assert_replay(existing, fingerprint)
        return session_out(existing)
    replay = _assert_no_other_active(db, user, client_id, fingerprint)
    if replay is not None:
        return session_out(replay)
    session = WorkoutSession(
        user_id=user.id,
        name=name,
        notes=notes,
        client_id=client_id,
        client_fingerprint=fingerprint,
        status="in_progress",
        started_at=datetime.now(timezone.utc),
    )
    db.add(session)
    replayed = _commit_created_session(db, user, session, fingerprint)
    if replayed is not None:
        return session_out(replayed)
    return _reload_session(db, user, session.id)


@router.post(
    "/sessions/from-template/{template_id}",
    status_code=201,
    response_model=SessionOut,
)
def create_session_from_template(
    template_id: int,
    body: SessionFromTemplateInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    client_id = _client_id(body.client_id)
    template = get_template(db, user, template_id, detail=True)
    program_id = body.program_id
    program_week_id = body.program_week_id
    if program_week_id is not None:
        week = get_week(db, user, program_id, program_week_id) if program_id else None
        if week is None:
            week = (
                db.query(ProgramWeek)
                .join(WorkoutProgram, ProgramWeek.program_id == WorkoutProgram.id)
                .filter(
                    ProgramWeek.id == program_week_id,
                    WorkoutProgram.user_id == user.id,
                )
                .first()
            )
        if week is None:
            raise HTTPException(404, "Program week not found")
        if program_id is not None and week.program_id != program_id:
            raise HTTPException(404, "Program week not found")
        program_id = week.program_id
    elif program_id is not None:
        get_program(db, user, program_id)
    name = clean_optional(body.name) or template.name
    notes = clean_optional(body.notes)
    fingerprint = _fingerprint(
        "template",
        {
            "template_id": template.id,
            "program_id": program_id,
            "program_week_id": program_week_id,
            "name": clean_optional(body.name),
            "notes": notes,
        },
    )
    existing = _find_client_session(db, user, client_id)
    if existing is not None:
        _assert_replay(existing, fingerprint)
        return session_out(existing)
    replay = _assert_no_other_active(db, user, client_id, fingerprint)
    if replay is not None:
        return session_out(replay)
    session = WorkoutSession(
        user_id=user.id,
        program_id=program_id,
        program_week_id=program_week_id,
        template_id=template.id,
        name=name,
        notes=notes,
        client_id=client_id,
        client_fingerprint=fingerprint,
        status="in_progress",
        started_at=datetime.now(timezone.utc),
    )
    db.add(session)
    db.flush()
    _copy_template(db, session, template)
    replayed = _commit_created_session(db, user, session, fingerprint)
    if replayed is not None:
        return session_out(replayed)
    return _reload_session(db, user, session.id)


@router.post(
    "/sessions/from-schedule/{program_id}/weeks/{week_id}/schedule/{entry_id}",
    status_code=201,
    response_model=SessionOut,
)
def create_session_from_schedule(
    program_id: int,
    week_id: int,
    entry_id: int,
    body: SessionFromScheduleInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    client_id = _client_id(body.client_id)
    # Validate ownership/existence before returning a replayed session.
    get_week(db, user, program_id, week_id)
    existing_entry = (
        db.query(ProgramScheduleEntry.id)
        .filter(
            ProgramScheduleEntry.id == entry_id,
            ProgramScheduleEntry.program_week_id == week_id,
        )
        .first()
    )
    if existing_entry is None:
        raise HTTPException(404, "Schedule entry not found")
    notes = clean_optional(body.notes)
    fingerprint = _fingerprint(
        "schedule",
        {
            "program_id": program_id,
            "week_id": week_id,
            "entry_id": entry_id,
            "name": clean_optional(body.name),
            "notes": notes,
        },
    )
    existing = _find_client_session(db, user, client_id)
    if existing is not None:
        _assert_replay(existing, fingerprint)
        return session_out(existing)
    replay = _assert_no_other_active(db, user, client_id, fingerprint)
    if replay is not None:
        return session_out(replay)
    with lock_week_for_update(db, user, program_id, week_id):
        entry = (
            db.query(ProgramScheduleEntry)
            .options(
                selectinload(ProgramScheduleEntry.exercises).selectinload(
                    ScheduleEntryExercise.sets
                ),
                selectinload(ProgramScheduleEntry.template),
            )
            .filter(
                ProgramScheduleEntry.id == entry_id,
                ProgramScheduleEntry.program_week_id == week_id,
            )
            .first()
        )
        if entry is None:
            raise HTTPException(404, "Schedule entry not found")
        name = (
            clean_optional(body.name)
            or entry.title
            or (entry.template.name if entry.template is not None else None)
            or "Workout"
        )
        session = WorkoutSession(
            user_id=user.id,
            program_id=program_id,
            program_week_id=week_id,
            template_id=entry.template_id,
            name=name,
            notes=notes,
            client_id=client_id,
            client_fingerprint=fingerprint,
            status="in_progress",
            started_at=datetime.now(timezone.utc),
        )
        db.add(session)
        db.flush()
        _copy_schedule_entry(db, session, entry)
        replayed = _commit_created_session(db, user, session, fingerprint)
        if replayed is not None:
            return session_out(replayed)
    return _reload_session(db, user, session.id)


@router.get("/sessions/{session_id}", response_model=SessionOut)
def get_session_detail(
    session_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    return session_out(get_session(db, user, session_id, detail=True))


@router.get(
    "/sessions/{session_id}/previous-results",
    response_model=SessionPreviousResultsOut,
)
def get_session_previous_results(
    session_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    session = get_session(db, user, session_id, detail=False)
    session_exercises = (
        db.query(
            WorkoutSessionExercise.id,
            WorkoutSessionExercise.source_exercise_id,
        )
        .filter(WorkoutSessionExercise.session_id == session.id)
        .order_by(
            WorkoutSessionExercise.sort_order.asc(),
            WorkoutSessionExercise.id.asc(),
        )
        .all()
    )
    source_ids = [
        row.source_exercise_id
        for row in session_exercises
        if row.source_exercise_id is not None
    ]
    previous_by_exercise = get_previous_results_for_exercises(
        db,
        user,
        source_ids,
        exclude_session_id=session.id,
    )
    items = []
    for row in session_exercises:
        base = (
            previous_by_exercise.get(row.source_exercise_id)
            if row.source_exercise_id is not None
            else None
        )
        if base is None:
            base = empty_previous_result(row.source_exercise_id)
        items.append({"session_exercise_id": row.id, **base})
    return {"session_id": session.id, "items": items}


@router.patch("/sessions/{session_id}", response_model=SessionOut)
def update_session(
    session_id: int,
    body: SessionPatch,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    with lock_session_for_update(db, user, session_id):
        session = get_session(db, user, session_id, detail=False)
        updates = body.model_dump(exclude_unset=True)
        if "name" in updates and updates["name"] is None:
            raise HTTPException(422, "name cannot be null")
        if "name" in updates:
            updates["name"] = clean_name(updates["name"])
        if "notes" in updates:
            updates["notes"] = clean_optional(updates["notes"])
        for field, value in updates.items():
            setattr(session, field, value)
        commit_or_conflict(db, "Could not update the workout session")
    return _reload_session(db, user, session_id)


def _finish_session(
    db: Session, user: User, session_id: int, target_status: str
) -> dict:
    with lock_session_for_update(db, user, session_id):
        session = get_session(db, user, session_id, detail=False)
        if session.status == target_status:
            return _reload_session(db, user, session_id)
        if session.status != "in_progress":
            raise HTTPException(409, "Workout session is already finished")
        now = datetime.now(timezone.utc)
        session.status = target_status
        session.finished_at = now
        session.duration_seconds = max(
            0, int((now - _utc(session.started_at)).total_seconds())
        )
        db.commit()
    return _reload_session(db, user, session_id)


@router.post("/sessions/{session_id}/finish", response_model=SessionOut)
def finish_session(
    session_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    return _finish_session(db, user, session_id, "completed")


@router.post("/sessions/{session_id}/abandon", response_model=SessionOut)
def abandon_session(
    session_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    return _finish_session(db, user, session_id, "abandoned")


@router.post(
    "/sessions/{session_id}/exercises",
    status_code=201,
    response_model=SessionExerciseOut,
)
def add_session_exercise(
    session_id: int,
    body: SessionExerciseInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    operation_key = _client_id(body.operation_key)
    with lock_session_for_update(db, user, session_id):
        session = get_session(db, user, session_id, detail=False)
        _assert_in_progress(session)
        exercise = (
            get_exercise(db, user, body.exercise_id)
            if body.exercise_id is not None
            else None
        )
        if body.name is not None:
            name = clean_name(body.name)
        elif exercise is not None:
            name = exercise.name
        else:
            raise HTTPException(422, "Provide exercise_id or name")
        payload = body.model_dump(mode="json", exclude={"operation_key"})
        payload["name"] = name
        fingerprint = _fingerprint("add_session_exercise", payload)
        existing = _find_exercise_by_operation(
            db, session.id, operation_key
        )
        if existing is not None:
            _assert_operation_replay(existing, fingerprint)
            return session_exercise_out(existing)
        row = WorkoutSessionExercise(
            session_id=session.id,
            source_exercise_id=body.exercise_id,
            exercise_name_snapshot=name,
            sort_order=(
                body.sort_order
                if body.sort_order is not None
                else _next_exercise_order(db, session.id)
            ),
            notes=clean_optional(body.notes),
            status="pending",
            operation_key=operation_key,
            operation_fingerprint=fingerprint,
        )
        db.add(row)
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            existing = _find_exercise_by_operation(
                db, session_id, operation_key
            )
            if existing is None:
                raise HTTPException(
                    409, "Could not add the exercise"
                ) from None
            _assert_operation_replay(existing, fingerprint)
            return session_exercise_out(existing)
    return session_exercise_out(row)


@router.post(
    "/sessions/{session_id}/exercises/reorder",
    response_model=SessionOut,
)
def reorder_session_exercises(
    session_id: int,
    body: SessionExerciseReorder,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    with lock_session_for_update(db, user, session_id):
        session = get_session(db, user, session_id, detail=True)
        _assert_in_progress(session)
        existing_by_id = {ex.id: ex for ex in session.exercises}
        if (
            len(body.exercise_ids) != len(set(body.exercise_ids))
            or set(body.exercise_ids) != set(existing_by_id.keys())
        ):
            raise HTTPException(
                422, "exercise_ids must match all exercises in the session"
            )
        for idx, exercise_id in enumerate(body.exercise_ids):
            existing_by_id[exercise_id].sort_order = idx
        commit_or_conflict(db, "Could not reorder exercises")
    return _reload_session(db, user, session_id)


@router.patch(
    "/sessions/{session_id}/exercises/{exercise_id}",
    response_model=SessionExerciseOut,
)
def update_session_exercise(
    session_id: int,
    exercise_id: int,
    body: SessionExercisePatch,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    with lock_session_for_update(db, user, session_id):
        session = get_session(db, user, session_id, detail=False)
        _assert_in_progress(session)
        row = get_session_exercise(db, user, session_id, exercise_id)
        updates = body.model_dump(exclude_unset=True)
        if "name" in updates and updates["name"] is None:
            raise HTTPException(422, "name cannot be null")
        if "sort_order" in updates and updates["sort_order"] is None:
            raise HTTPException(422, "sort_order cannot be null")
        if "exercise_id" in updates:
            new_exercise_id = updates.pop("exercise_id")
            if new_exercise_id is not None:
                catalog_exercise = get_exercise(db, user, new_exercise_id)
                row.source_exercise_id = catalog_exercise.id
                if "name" not in updates:
                    row.exercise_name_snapshot = catalog_exercise.name
            else:
                if "name" not in updates:
                    raise HTTPException(
                        422, "name is required when clearing exercise_id"
                    )
                row.source_exercise_id = None
        if "name" in updates:
            updates["exercise_name_snapshot"] = updates.pop("name")
        if "notes" in updates:
            updates["notes"] = clean_optional(updates["notes"])
        for field, value in updates.items():
            setattr(row, field, value)
        commit_or_conflict(db, "Could not update the exercise")
    return session_exercise_out(row)


@router.delete(
    "/sessions/{session_id}/exercises/{exercise_id}", status_code=204
)
def delete_session_exercise(
    session_id: int,
    exercise_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    with lock_session_for_update(db, user, session_id):
        session = get_session(db, user, session_id, detail=False)
        _assert_in_progress(session)
        row = get_session_exercise(db, user, session_id, exercise_id)
        db.delete(row)
        db.commit()
    return Response(status_code=204)


@router.post(
    "/sessions/{session_id}/exercises/{exercise_id}/sets",
    status_code=201,
    response_model=SessionSetOut,
)
def add_session_set(
    session_id: int,
    exercise_id: int,
    body: SessionSetInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    operation_key = _client_id(body.operation_key)
    with lock_session_for_update(db, user, session_id):
        session = get_session(db, user, session_id, detail=False)
        _assert_in_progress(session)
        exercise = get_session_exercise(db, user, session_id, exercise_id)
        _validate_target_range(body.target_reps_min, body.target_reps_max)
        fingerprint = _fingerprint(
            "add_session_set",
            body.model_dump(mode="json", exclude={"operation_key"}),
        )
        existing = _find_set_by_operation(db, exercise.id, operation_key)
        if existing is not None:
            _assert_operation_replay(existing, fingerprint)
            return session_set_out(existing)
        set_number = (
            body.set_number
            if body.set_number is not None
            else _next_set_number(db, exercise.id)
        )
        duplicate = (
            db.query(WorkoutSessionSet.id)
            .filter_by(session_exercise_id=exercise.id, set_number=set_number)
            .first()
        )
        if duplicate is not None:
            raise HTTPException(409, "This set number already exists")
        item = WorkoutSessionSet(
            session_exercise_id=exercise.id,
            set_number=set_number,
            set_type=body.set_type,
            target_reps_min=body.target_reps_min,
            target_reps_max=body.target_reps_max,
            target_weight=body.target_weight,
            target_rir=body.target_rir,
            target_rpe=body.target_rpe,
            actual_reps=body.actual_reps,
            actual_weight=body.actual_weight,
            actual_rir=body.actual_rir,
            actual_rpe=body.actual_rpe,
            rest_seconds=body.rest_seconds,
            notes=clean_optional(body.notes),
            completed=False,
            operation_key=operation_key,
            operation_fingerprint=fingerprint,
        )
        db.add(item)
        db.flush()
        _recompute_exercise_status(db, exercise)
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            existing = _find_set_by_operation(db, exercise_id, operation_key)
            if existing is None:
                raise HTTPException(
                    409, "This set number already exists"
                ) from None
            _assert_operation_replay(existing, fingerprint)
            return session_set_out(existing)
    return session_set_out(item)


@router.patch(
    "/sessions/{session_id}/sets/{set_id}", response_model=SessionSetOut
)
def update_session_set(
    session_id: int,
    set_id: int,
    body: SessionSetPatch,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    with lock_session_for_update(db, user, session_id):
        session = get_session(db, user, session_id, detail=False)
        _assert_in_progress(session)
        item = get_session_set(db, user, session_id, set_id)
        updates = body.model_dump(exclude_unset=True)
        for field, value in updates.items():
            if field == "notes":
                value = clean_optional(value)
            setattr(item, field, value)
        if item.completed and item.actual_reps is None:
            raise HTTPException(422, "A completed set requires actual_reps")
        commit_or_conflict(db, "Could not update the set")
    return session_set_out(item)


@router.delete(
    "/sessions/{session_id}/sets/{set_id}", status_code=204
)
def delete_session_set(
    session_id: int,
    set_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    with lock_session_for_update(db, user, session_id):
        session = get_session(db, user, session_id, detail=False)
        _assert_in_progress(session)
        item = get_session_set(db, user, session_id, set_id)
        exercise = get_session_exercise(
            db, user, session_id, item.session_exercise_id
        )
        db.delete(item)
        db.flush()
        _recompute_exercise_status(db, exercise)
        db.commit()
    return Response(status_code=204)


@router.post(
    "/sessions/{session_id}/sets/{set_id}/complete",
    response_model=SessionSetOut,
)
def complete_session_set(
    session_id: int,
    set_id: int,
    body: SessionCompleteInput | None = None,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    with lock_session_for_update(db, user, session_id):
        session = get_session(db, user, session_id, detail=False)
        _assert_in_progress(session)
        item = get_session_set(db, user, session_id, set_id)
        if item.completed:
            return session_set_out(item)
        if body is not None:
            for field, value in body.model_dump(exclude_unset=True).items():
                setattr(item, field, value)
        if item.actual_reps is None:
            raise HTTPException(422, "actual_reps is required before completion")
        item.completed = True
        item.completed_at = datetime.now(timezone.utc)
        exercise = get_session_exercise(
            db, user, session_id, item.session_exercise_id
        )
        db.flush()
        _recompute_exercise_status(db, exercise)
        commit_or_conflict(db, "Could not complete the set")
    return session_set_out(item)


@router.post(
    "/sessions/{session_id}/sets/{set_id}/uncomplete",
    response_model=SessionSetOut,
)
def uncomplete_session_set(
    session_id: int,
    set_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    with lock_session_for_update(db, user, session_id):
        session = get_session(db, user, session_id, detail=False)
        _assert_in_progress(session)
        item = get_session_set(db, user, session_id, set_id)
        if not item.completed:
            return session_set_out(item)
        item.completed = False
        item.completed_at = None
        exercise = get_session_exercise(
            db, user, session_id, item.session_exercise_id
        )
        db.flush()
        _recompute_exercise_status(db, exercise)
        commit_or_conflict(db, "Could not uncomplete the set")
    return session_set_out(item)
