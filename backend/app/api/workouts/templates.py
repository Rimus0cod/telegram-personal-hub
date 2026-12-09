"""Workout templates, their exercises and planned sets."""

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import Field, field_validator
from sqlalchemy import func
from sqlalchemy.orm import Session, selectinload

from app.database import get_db
from app.dependencies.auth import current_user
from app.models.models import (
    Exercise,
    ExerciseMuscleGroup,
    ProgramScheduleEntry,
    TemplateExercise,
    TemplateExerciseSet,
    User,
    WorkoutTemplate,
)

from .common import (
    SET_TYPES,
    StrictModel,
    clean_name,
    clean_optional,
    commit_or_conflict,
    get_exercise,
    get_template,
    get_template_exercise,
    get_template_set,
    template_exercise_out,
    template_out,
    template_set_out,
)
from .schemas import (
    TemplateExerciseOut,
    TemplateListOut,
    TemplateOut,
    TemplateSetOut,
    TemplateSummaryOut,
)

router = APIRouter()


class TemplateInput(StrictModel):
    name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=4000)

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str) -> str:
        return clean_name(value)


class TemplatePatch(StrictModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=4000)

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str | None) -> str | None:
        return clean_name(value) if value is not None else None


class TemplateExerciseInput(StrictModel):
    exercise_id: int = Field(ge=1)
    sort_order: int | None = Field(default=None, ge=0, le=100000)
    notes: str | None = Field(default=None, max_length=4000)
    rest_seconds: int = Field(default=90, ge=0, le=3600)


class TemplateExercisePatch(StrictModel):
    sort_order: int | None = Field(default=None, ge=0, le=100000)
    notes: str | None = Field(default=None, max_length=4000)
    rest_seconds: int | None = Field(default=None, ge=0, le=3600)


class TemplateSetInput(StrictModel):
    set_number: int | None = Field(default=None, ge=1, le=100)
    set_type: str = Field(default="working", max_length=10)
    target_reps_min: int = Field(ge=1, le=100)
    target_reps_max: int = Field(ge=1, le=100)
    target_weight: float | None = Field(default=None, ge=0, le=1000)
    target_rir: int | None = Field(default=None, ge=0, le=10)
    target_rpe: float | None = Field(default=None, ge=1, le=10)
    rest_seconds: int | None = Field(default=None, ge=0, le=3600)

    @field_validator("set_type")
    @classmethod
    def validate_type(cls, value: str) -> str:
        if value not in SET_TYPES:
            raise ValueError("Invalid set_type")
        return value


class TemplateSetPatch(StrictModel):
    set_number: int | None = Field(default=None, ge=1, le=100)
    set_type: str | None = Field(default=None, max_length=10)
    target_reps_min: int | None = Field(default=None, ge=1, le=100)
    target_reps_max: int | None = Field(default=None, ge=1, le=100)
    target_weight: float | None = Field(default=None, ge=0, le=1000)
    target_rir: int | None = Field(default=None, ge=0, le=10)
    target_rpe: float | None = Field(default=None, ge=1, le=10)
    rest_seconds: int | None = Field(default=None, ge=0, le=3600)

    @field_validator("set_type")
    @classmethod
    def validate_type(cls, value: str | None) -> str | None:
        if value is not None and value not in SET_TYPES:
            raise ValueError("Invalid set_type")
        return value


def _validate_rep_range(low: int, high: int) -> None:
    if low > high:
        raise HTTPException(
            422, "target_reps_min cannot be greater than target_reps_max"
        )


def _next_sort_order(db: Session, template_id: int) -> int:
    highest = (
        db.query(func.max(TemplateExercise.sort_order))
        .filter(TemplateExercise.template_id == template_id)
        .scalar()
    )
    return (highest or 0) + 1


def _next_set_number(db: Session, template_exercise_id: int) -> int:
    highest = (
        db.query(func.max(TemplateExerciseSet.set_number))
        .filter(
            TemplateExerciseSet.template_exercise_id == template_exercise_id
        )
        .scalar()
    )
    return (highest or 0) + 1


def _reload_exercise(
    db: Session, user: User, template_id: int, exercise_row_id: int
) -> dict:
    db.expire_all()
    row = (
        db.query(TemplateExercise)
        .join(WorkoutTemplate, TemplateExercise.template_id == WorkoutTemplate.id)
        .options(
            selectinload(TemplateExercise.exercise)
            .selectinload(Exercise.muscle_groups)
            .selectinload(ExerciseMuscleGroup.muscle_group),
            selectinload(TemplateExercise.sets),
        )
        .filter(
            TemplateExercise.id == exercise_row_id,
            TemplateExercise.template_id == template_id,
            WorkoutTemplate.user_id == user.id,
        )
        .first()
    )
    if row is None:
        raise HTTPException(404, "Template exercise not found")
    return template_exercise_out(row)


@router.get("/templates", response_model=TemplateListOut)
def list_templates(
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0, le=100000),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    rows = (
        db.query(WorkoutTemplate)
        .filter(WorkoutTemplate.user_id == user.id)
        .options(*_template_options())
        .order_by(WorkoutTemplate.updated_at.desc(), WorkoutTemplate.id.desc())
        .offset(offset)
        .limit(limit + 1)
        .all()
    )
    return {
        "items": [template_out(row) for row in rows[:limit]],
        "limit": limit,
        "offset": offset,
        "has_more": len(rows) > limit,
    }


def _template_options():
    return [
        selectinload(WorkoutTemplate.exercises).selectinload(
            TemplateExercise.sets
        ),
        selectinload(WorkoutTemplate.exercises)
        .selectinload(TemplateExercise.exercise)
        .selectinload(Exercise.muscle_groups)
        .selectinload(ExerciseMuscleGroup.muscle_group),
    ]


@router.post("/templates", status_code=201, response_model=TemplateSummaryOut)
def create_template(
    body: TemplateInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    template = WorkoutTemplate(
        user_id=user.id,
        name=clean_name(body.name),
        description=clean_optional(body.description),
    )
    db.add(template)
    commit_or_conflict(db, "Could not save the template")
    return template_out(template)


@router.get("/templates/{template_id}", response_model=TemplateOut)
def get_template_detail(
    template_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    return template_out(
        get_template(db, user, template_id, detail=True), detail=True
    )


@router.patch("/templates/{template_id}", response_model=TemplateSummaryOut)
def update_template(
    template_id: int,
    body: TemplatePatch,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    template = get_template(db, user, template_id)
    updates = body.model_dump(exclude_unset=True)
    if "name" in updates and updates["name"] is None:
        raise HTTPException(422, "name cannot be null")
    for field in ("name", "description"):
        if field in updates:
            value = updates[field]
            if field == "description":
                value = clean_optional(value)
            setattr(template, field, value)
    commit_or_conflict(db, "Could not update the template")
    return template_out(template)


@router.delete("/templates/{template_id}", status_code=204)
def delete_template(
    template_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    template = get_template(db, user, template_id)
    # SQLite does not enable foreign-key actions by default. Detach scheduled
    # days explicitly so a deleted template can never leave a dangling id.
    db.query(ProgramScheduleEntry).filter(
        ProgramScheduleEntry.template_id == template.id
    ).update(
        {ProgramScheduleEntry.template_id: None},
        synchronize_session="fetch",
    )
    db.delete(template)
    db.commit()
    db.expire_all()
    return Response(status_code=204)


@router.post(
    "/templates/{template_id}/exercises",
    status_code=201,
    response_model=TemplateExerciseOut,
)
def add_template_exercise(
    template_id: int,
    body: TemplateExerciseInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    template = get_template(db, user, template_id)
    get_exercise(db, user, body.exercise_id)
    row = TemplateExercise(
        template_id=template.id,
        exercise_id=body.exercise_id,
        sort_order=(
            body.sort_order
            if body.sort_order is not None
            else _next_sort_order(db, template.id)
        ),
        notes=clean_optional(body.notes),
        rest_seconds=body.rest_seconds,
    )
    db.add(row)
    commit_or_conflict(db, "Could not add the exercise")
    return _reload_exercise(db, user, template.id, row.id)


@router.patch(
    "/templates/{template_id}/exercises/{exercise_id}",
    response_model=TemplateExerciseOut,
)
def update_template_exercise(
    template_id: int,
    exercise_id: int,
    body: TemplateExercisePatch,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    row = get_template_exercise(db, user, template_id, exercise_id)
    updates = body.model_dump(exclude_unset=True)
    for field in ("sort_order", "rest_seconds"):
        if field in updates and updates[field] is None:
            raise HTTPException(422, f"{field} cannot be null")
    if "notes" in updates:
        updates["notes"] = clean_optional(updates["notes"])
    for field, value in updates.items():
        setattr(row, field, value)
    commit_or_conflict(db, "Could not update the exercise")
    return _reload_exercise(db, user, template_id, row.id)


@router.delete("/templates/{template_id}/exercises/{exercise_id}", status_code=204)
def delete_template_exercise(
    template_id: int,
    exercise_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    row = get_template_exercise(db, user, template_id, exercise_id)
    db.delete(row)
    db.commit()
    return Response(status_code=204)


@router.post(
    "/templates/{template_id}/exercises/{exercise_id}/sets",
    status_code=201,
    response_model=TemplateSetOut,
)
def add_template_set(
    template_id: int,
    exercise_id: int,
    body: TemplateSetInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    row = get_template_exercise(db, user, template_id, exercise_id)
    _validate_rep_range(body.target_reps_min, body.target_reps_max)
    set_number = (
        body.set_number
        if body.set_number is not None
        else _next_set_number(db, row.id)
    )
    duplicate = (
        db.query(TemplateExerciseSet.id)
        .filter_by(template_exercise_id=row.id, set_number=set_number)
        .first()
    )
    if duplicate is not None:
        raise HTTPException(409, "This set number already exists")
    item = TemplateExerciseSet(
        template_exercise_id=row.id,
        set_number=set_number,
        set_type=body.set_type,
        target_reps_min=body.target_reps_min,
        target_reps_max=body.target_reps_max,
        target_weight=body.target_weight,
        target_rir=body.target_rir,
        target_rpe=body.target_rpe,
        rest_seconds=body.rest_seconds,
    )
    db.add(item)
    commit_or_conflict(db, "This set number already exists")
    return template_set_out(item)


@router.patch(
    "/templates/{template_id}/exercises/{exercise_id}/sets/{set_id}",
    response_model=TemplateSetOut,
)
def update_template_set(
    template_id: int,
    exercise_id: int,
    set_id: int,
    body: TemplateSetPatch,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    item = get_template_set(db, user, template_id, exercise_id, set_id)
    updates = body.model_dump(exclude_unset=True)
    for field in ("set_number", "set_type", "target_reps_min", "target_reps_max"):
        if field in updates and updates[field] is None:
            raise HTTPException(422, f"{field} cannot be null")
    low = updates.get("target_reps_min", item.target_reps_min)
    high = updates.get("target_reps_max", item.target_reps_max)
    _validate_rep_range(low, high)
    for field, value in updates.items():
        setattr(item, field, value)
    commit_or_conflict(db, "This set number already exists")
    return template_set_out(item)


@router.delete(
    "/templates/{template_id}/exercises/{exercise_id}/sets/{set_id}",
    status_code=204,
)
def delete_template_set(
    template_id: int,
    exercise_id: int,
    set_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    item = get_template_set(db, user, template_id, exercise_id, set_id)
    db.delete(item)
    db.commit()
    return Response(status_code=204)
