"""Exercise library and muscle-group endpoints."""

from datetime import timezone

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import Field, field_validator
from sqlalchemy import and_, func, or_
from sqlalchemy.orm import Session, selectinload

from app.database import get_db
from app.dependencies.auth import current_user
from app.models.models import (
    Exercise,
    ExerciseMuscleGroup,
    MuscleGroup,
    TemplateExercise,
    User,
    WorkoutSession,
    WorkoutSessionExercise,
)

from .common import (
    StrictModel,
    clean_name,
    clean_optional,
    commit_or_conflict,
    exercise_out,
    get_exercise,
    get_owned_exercise,
    replace_muscle_groups,
)
from .schemas import (
    ExerciseHistoryOut,
    ExerciseListOut,
    ExerciseOut,
    MuscleGroupOut,
    PreviousExerciseResultOut,
)
from .exercise_i18n import match_equipment_keys, match_system_exercise_names
from .sessions import empty_previous_result, get_previous_results_for_exercises

router = APIRouter()


class ExerciseInput(StrictModel):
    name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=4000)
    equipment: str | None = Field(default=None, max_length=40)
    movement_type: str | None = Field(default=None, max_length=40)
    primary_muscle_groups: list[str] = Field(default_factory=list, max_length=20)
    secondary_muscle_groups: list[str] = Field(default_factory=list, max_length=20)

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str) -> str:
        return clean_name(value)


class ExercisePatch(StrictModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=4000)
    equipment: str | None = Field(default=None, max_length=40)
    movement_type: str | None = Field(default=None, max_length=40)
    primary_muscle_groups: list[str] | None = Field(default=None, max_length=20)
    secondary_muscle_groups: list[str] | None = Field(default=None, max_length=20)

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str | None) -> str | None:
        return clean_name(value) if value is not None else None


def _like(term: str) -> str:
    escaped = (
        term.strip()
        .lower()
        .replace("\\", "\\\\")
        .replace("%", "\\%")
        .replace("_", "\\_")
    )
    return f"%{escaped}%"


def _reload(db: Session, user: User, exercise_id: int) -> dict:
    # Relationship collections are cached on the identity map; drop them before
    # serializing so a PATCH returns the new primary/secondary lists.
    db.expire_all()
    return exercise_out(get_exercise(db, user, exercise_id))


@router.get("/muscle-groups", response_model=list[MuscleGroupOut])
def list_muscle_groups(
    db: Session = Depends(get_db),
    _user: User = Depends(current_user),
):
    rows = (
        db.query(MuscleGroup)
        .order_by(MuscleGroup.sort_order.asc(), MuscleGroup.key.asc())
        .all()
    )
    return [
        {"key": row.key, "sort_order": row.sort_order}
        for row in rows
    ]


@router.get("/exercises", response_model=ExerciseListOut)
def list_exercises(
    search: str | None = Query(default=None, max_length=100),
    muscle_group: str | None = Query(default=None, max_length=40),
    equipment: str | None = Query(default=None, max_length=40),
    scope: str = Query(default="all", pattern="^(all|system|personal)$"),
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0, le=100000),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    query = db.query(Exercise)
    if scope == "system":
        query = query.filter(Exercise.is_system.is_(True))
    elif scope == "personal":
        query = query.filter(Exercise.user_id == user.id)
    else:
        query = query.filter(
            or_(Exercise.user_id == user.id, Exercise.is_system.is_(True))
        )

    if search and search.strip():
        pattern = _like(search)
        conditions = [
            func.lower(Exercise.name).like(pattern, escape="\\"),
            func.lower(func.coalesce(Exercise.description, "")).like(
                pattern, escape="\\"
            ),
            func.lower(func.coalesce(Exercise.equipment, "")).like(
                pattern, escape="\\"
            ),
        ]
        matched_names = match_system_exercise_names(search)
        if matched_names:
            conditions.append(
                and_(Exercise.is_system.is_(True), Exercise.name.in_(matched_names))
            )
        matched_equipment = match_equipment_keys(search)
        if matched_equipment:
            conditions.append(
                func.lower(func.coalesce(Exercise.equipment, "")).in_(matched_equipment)
            )
        query = query.filter(or_(*conditions))
    if equipment and equipment.strip():
        query = query.filter(
            func.lower(func.coalesce(Exercise.equipment, ""))
            == equipment.strip().lower()
        )
    if muscle_group and muscle_group.strip():
        key = muscle_group.strip().lower()
        query = query.filter(
            Exercise.muscle_groups.any(
                ExerciseMuscleGroup.muscle_group.has(MuscleGroup.key == key)
            )
        )

    rows = (
        query
        .options(
            selectinload(Exercise.muscle_groups).selectinload(
                ExerciseMuscleGroup.muscle_group
            )
        )
        .order_by(Exercise.is_system.desc(), Exercise.name.asc(), Exercise.id.asc())
        .offset(offset)
        .limit(limit + 1)
        .all()
    )
    has_more = len(rows) > limit
    return {
        "items": [exercise_out(row) for row in rows[:limit]],
        "limit": limit,
        "offset": offset,
        "has_more": has_more,
    }


@router.get("/exercises/{exercise_id}", response_model=ExerciseOut)
def get_exercise_detail(
    exercise_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    return exercise_out(get_exercise(db, user, exercise_id))


@router.get(
    "/exercises/{exercise_id}/previous",
    response_model=PreviousExerciseResultOut,
)
def get_exercise_previous_results(
    exercise_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    exercise = get_exercise(db, user, exercise_id)
    results = get_previous_results_for_exercises(db, user, [exercise.id])
    return results.get(exercise.id) or empty_previous_result(exercise.id)


@router.get(
    "/exercises/{exercise_id}/history",
    response_model=ExerciseHistoryOut,
)
def get_exercise_history(
    exercise_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    exercise = get_exercise(db, user, exercise_id)
    rows = (
        db.query(WorkoutSessionExercise, WorkoutSession)
        .join(WorkoutSession, WorkoutSession.id == WorkoutSessionExercise.session_id)
        .options(selectinload(WorkoutSessionExercise.sets))
        .filter(
            WorkoutSession.user_id == user.id,
            WorkoutSession.status == "completed",
            WorkoutSession.finished_at.is_not(None),
            WorkoutSessionExercise.source_exercise_id == exercise.id,
        )
        .order_by(WorkoutSession.finished_at.desc(), WorkoutSession.id.desc())
        .limit(30)
        .all()
    )
    points: list[dict] = []
    for session_exercise, session in reversed(rows):
        working = [
            s for s in sorted(session_exercise.sets, key=lambda x: (x.set_number, x.id))
            if s.completed and s.set_type != "warmup"
        ]
        if not working:
            continue
        weighted = [
            s for s in working if s.actual_weight is not None and s.actual_weight > 0
        ]
        if weighted:
            best_set = max(
                weighted,
                key=lambda s: (float(s.actual_weight), int(s.actual_reps or 0)),
            )
            max_weight = round(float(best_set.actual_weight), 2)
            best_reps = best_set.actual_reps
        else:
            max_weight = None
            best_reps = max(
                (s.actual_reps for s in working if s.actual_reps is not None),
                default=None,
            )

        e1rms = [
            round(float(s.actual_weight) * (1.0 + s.actual_reps / 30.0), 1)
            for s in working
            if s.actual_weight is not None
            and s.actual_weight > 0
            and s.actual_reps is not None
            and s.actual_reps > 0
        ]
        estimated_1rm = max(e1rms) if e1rms else None

        volumes = [
            float(s.actual_weight) * s.actual_reps
            for s in working
            if s.actual_weight is not None and s.actual_reps is not None
        ]
        total_volume = round(sum(volumes), 1) if volumes else None

        finished_at = session.finished_at
        if finished_at.tzinfo is None:
            finished_at = finished_at.replace(tzinfo=timezone.utc)
        points.append({
            "session_id": session.id,
            "date": finished_at,
            "session_name": session.name,
            "max_weight": max_weight,
            "best_reps": best_reps,
            "estimated_1rm": estimated_1rm,
            "total_volume": total_volume,
            "working_sets": len(working),
            "sets": [
                {
                    "weight": None if s.actual_weight is None else round(float(s.actual_weight), 2),
                    "reps": s.actual_reps,
                }
                for s in working
            ],
        })

    return {
        "exercise_id": exercise.id,
        "exercise_name": exercise.name,
        "points": points,
    }


@router.post("/exercises", status_code=201, response_model=ExerciseOut)
def create_exercise(
    body: ExerciseInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    exercise = Exercise(
        user_id=user.id,
        name=clean_name(body.name),
        description=clean_optional(body.description),
        equipment=clean_optional(body.equipment),
        movement_type=clean_optional(body.movement_type),
        is_system=False,
    )
    db.add(exercise)
    db.flush()
    replace_muscle_groups(
        db,
        exercise,
        body.primary_muscle_groups,
        body.secondary_muscle_groups,
    )
    commit_or_conflict(db, "Could not save the exercise")
    return _reload(db, user, exercise.id)


@router.patch("/exercises/{exercise_id}", response_model=ExerciseOut)
def update_exercise(
    exercise_id: int,
    body: ExercisePatch,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    exercise = get_owned_exercise(db, user, exercise_id)
    updates = body.model_dump(exclude_unset=True)
    if "name" in updates and updates["name"] is None:
        raise HTTPException(422, "name cannot be null")
    for field in ("name", "description", "equipment", "movement_type"):
        if field in updates:
            value = updates[field]
            if field != "name":
                value = clean_optional(value)
            setattr(exercise, field, value)
    if (
        "primary_muscle_groups" in updates
        and updates["primary_muscle_groups"] is None
    ) or (
        "secondary_muscle_groups" in updates
        and updates["secondary_muscle_groups"] is None
    ):
        raise HTTPException(422, "muscle group lists cannot be null")
    if (
        "primary_muscle_groups" in updates
        or "secondary_muscle_groups" in updates
    ):
        primary = updates.get("primary_muscle_groups")
        secondary = updates.get("secondary_muscle_groups")
        if primary is None:
            primary = [
                link.muscle_group.key
                for link in exercise.muscle_groups
                if link.role == "primary" and link.muscle_group is not None
            ]
        if secondary is None:
            secondary = [
                link.muscle_group.key
                for link in exercise.muscle_groups
                if link.role == "secondary" and link.muscle_group is not None
            ]
        replace_muscle_groups(db, exercise, primary, secondary)
    commit_or_conflict(db, "Could not update the exercise")
    return _reload(db, user, exercise_id)


@router.delete("/exercises/{exercise_id}", status_code=204)
def delete_exercise(
    exercise_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    exercise = get_owned_exercise(db, user, exercise_id)
    used = (
        db.query(TemplateExercise.id)
        .filter(TemplateExercise.exercise_id == exercise.id)
        .first()
    )
    if used is not None:
        raise HTTPException(
            409,
            "Exercise is used by a template. Remove it from the template first.",
        )
    db.delete(exercise)
    db.commit()
    return Response(status_code=204)
