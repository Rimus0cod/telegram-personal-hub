"""Workout programs, program weeks and their weekly schedule."""

from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import Field, field_validator
from sqlalchemy import func
from sqlalchemy.orm import Session, selectinload

from app.database import get_db
from app.dependencies.auth import current_user
from app.models.models import (
    ProgramScheduleEntry,
    ProgramWeek,
    ScheduleEntryExercise,
    ScheduleEntrySet,
    User,
    WorkoutProgram,
    WorkoutTemplate,
)

from .common import (
    SET_TYPES,
    WEEK_TYPES,
    StrictModel,
    clean_name,
    clean_optional,
    clear_snapshot,
    commit_or_conflict,
    copy_snapshot,
    get_exercise,
    get_program,
    get_schedule_entry,
    get_schedule_exercise,
    get_schedule_set,
    get_template,
    get_week,
    lock_week_for_update,
    next_snapshot_set_number,
    next_snapshot_sort_order,
    program_out,
    schedule_entry_detail_out,
    schedule_exercise_out,
    schedule_set_out,
    snapshot_template,
    week_out,
)
from .schemas import (
    ProgramListOut,
    ProgramOut,
    ProgramSummaryOut,
    ScheduleEntryDetailOut,
    ScheduleExerciseOut,
    ScheduleOut,
    ScheduleSetOut,
    WeekOut,
)

router = APIRouter()


class ProgramInput(StrictModel):
    name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=4000)
    goal: str | None = Field(default=None, max_length=40)
    duration_weeks: int = Field(ge=1, le=104)
    start_date: date | None = None

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str) -> str:
        return clean_name(value)


class ProgramPatch(StrictModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=4000)
    goal: str | None = Field(default=None, max_length=40)
    duration_weeks: int | None = Field(default=None, ge=1, le=104)
    start_date: date | None = None

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str | None) -> str | None:
        return clean_name(value) if value is not None else None


class WeekInput(StrictModel):
    week_number: int = Field(ge=1, le=104)
    name: str | None = Field(default=None, max_length=80)
    week_type: str = Field(default="normal", max_length=16)
    notes: str | None = Field(default=None, max_length=4000)

    @field_validator("week_type")
    @classmethod
    def validate_type(cls, value: str) -> str:
        if value not in WEEK_TYPES:
            raise ValueError("Invalid week_type")
        return value


class WeekPatch(StrictModel):
    week_number: int | None = Field(default=None, ge=1, le=104)
    name: str | None = Field(default=None, max_length=80)
    week_type: str | None = Field(default=None, max_length=16)
    notes: str | None = Field(default=None, max_length=4000)

    @field_validator("week_type")
    @classmethod
    def validate_type(cls, value: str | None) -> str | None:
        if value is not None and value not in WEEK_TYPES:
            raise ValueError("Invalid week_type")
        return value


class WeekCopyInput(StrictModel):
    target_week_number: int | None = Field(default=None, ge=1, le=104)


class ScheduleEntryInput(StrictModel):
    day_of_week: int = Field(ge=1, le=7)
    template_id: int | None = None
    title: str | None = Field(default=None, max_length=120)
    notes: str | None = Field(default=None, max_length=4000)
    sort_order: int = Field(default=0, ge=0, le=1000)


class ScheduleInput(StrictModel):
    entries: list[ScheduleEntryInput] = Field(default_factory=list, max_length=28)


class ScheduleEntryPatch(StrictModel):
    title: str | None = Field(default=None, max_length=120)
    notes: str | None = Field(default=None, max_length=4000)
    sort_order: int | None = Field(default=None, ge=0, le=1000)


class ScheduleExerciseInput(StrictModel):
    exercise_id: int | None = Field(default=None, ge=1)
    name: str | None = Field(default=None, max_length=120)
    sort_order: int | None = Field(default=None, ge=0, le=100000)
    notes: str | None = Field(default=None, max_length=4000)
    rest_seconds: int = Field(default=90, ge=0, le=3600)


class ScheduleExercisePatch(StrictModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    sort_order: int | None = Field(default=None, ge=0, le=100000)
    notes: str | None = Field(default=None, max_length=4000)
    rest_seconds: int | None = Field(default=None, ge=0, le=3600)

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str | None) -> str | None:
        return clean_name(value) if value is not None else None


class ScheduleSetInput(StrictModel):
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


class ScheduleSetPatch(StrictModel):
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


def _week_detail(
    db: Session, user: User, program_id: int, week_id: int
) -> ProgramWeek:
    week = (
        db.query(ProgramWeek)
        .join(WorkoutProgram, ProgramWeek.program_id == WorkoutProgram.id)
        .options(
            selectinload(ProgramWeek.schedule_entries)
            .selectinload(ProgramScheduleEntry.template),
            selectinload(ProgramWeek.schedule_entries)
            .selectinload(ProgramScheduleEntry.exercises)
            .selectinload(ScheduleEntryExercise.sets),
        )
        .filter(
            ProgramWeek.id == week_id,
            ProgramWeek.program_id == program_id,
            WorkoutProgram.user_id == user.id,
        )
        .first()
    )
    if week is None:
        raise HTTPException(404, "Program week not found")
    return week


def _entry_detail(
    db: Session, user: User, program_id: int, week_id: int, entry_id: int
) -> ProgramScheduleEntry:
    entry = (
        db.query(ProgramScheduleEntry)
        .join(ProgramWeek, ProgramScheduleEntry.program_week_id == ProgramWeek.id)
        .join(WorkoutProgram, ProgramWeek.program_id == WorkoutProgram.id)
        .options(
            selectinload(ProgramScheduleEntry.exercises).selectinload(
                ScheduleEntryExercise.sets
            )
        )
        .filter(
            ProgramScheduleEntry.id == entry_id,
            ProgramScheduleEntry.program_week_id == week_id,
            ProgramWeek.program_id == program_id,
            WorkoutProgram.user_id == user.id,
        )
        .first()
    )
    if entry is None:
        raise HTTPException(404, "Schedule entry not found")
    return entry


def _reload_schedule_exercise(
    db: Session,
    user: User,
    program_id: int,
    week_id: int,
    entry_id: int,
    exercise_row_id: int,
) -> dict:
    db.expire_all()
    row = get_schedule_exercise(
        db, user, program_id, week_id, entry_id, exercise_row_id
    )
    return schedule_exercise_out(row)


def _assert_week_fits(program: WorkoutProgram, week_number: int) -> None:
    if week_number > program.duration_weeks:
        raise HTTPException(
            422,
            "week_number cannot exceed the program's duration_weeks",
        )


@router.get("/programs", response_model=ProgramListOut)
def list_programs(
    status: str = Query(
        default="all", pattern="^(all|draft|active|completed|archived)$"
    ),
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0, le=100000),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    query = db.query(WorkoutProgram).filter(WorkoutProgram.user_id == user.id)
    if status != "all":
        query = query.filter(WorkoutProgram.status == status)
    rows = (
        query.options(selectinload(WorkoutProgram.weeks))
        .order_by(WorkoutProgram.updated_at.desc(), WorkoutProgram.id.desc())
        .offset(offset)
        .limit(limit + 1)
        .all()
    )
    return {
        "items": [program_out(row) for row in rows[:limit]],
        "limit": limit,
        "offset": offset,
        "has_more": len(rows) > limit,
    }


@router.post("/programs", status_code=201, response_model=ProgramSummaryOut)
def create_program(
    body: ProgramInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    program = WorkoutProgram(
        user_id=user.id,
        name=clean_name(body.name),
        description=clean_optional(body.description),
        goal=clean_optional(body.goal),
        duration_weeks=body.duration_weeks,
        start_date=body.start_date,
        status="draft",
    )
    db.add(program)
    commit_or_conflict(db, "Could not save the program")
    return program_out(program)


@router.get("/programs/{program_id}", response_model=ProgramOut)
def get_program_detail(
    program_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    return program_out(get_program(db, user, program_id, detail=True), detail=True)


@router.patch("/programs/{program_id}", response_model=ProgramSummaryOut)
def update_program(
    program_id: int,
    body: ProgramPatch,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    program = get_program(db, user, program_id)
    updates = body.model_dump(exclude_unset=True)
    for field in ("name", "duration_weeks"):
        if field in updates and updates[field] is None:
            raise HTTPException(422, f"{field} cannot be null")
    if "duration_weeks" in updates:
        highest = (
            db.query(func.max(ProgramWeek.week_number))
            .filter(ProgramWeek.program_id == program.id)
            .scalar()
        )
        if highest is not None and updates["duration_weeks"] < highest:
            raise HTTPException(
                409,
                "duration_weeks cannot be smaller than an existing week",
            )
    for field in ("name", "description", "goal", "duration_weeks", "start_date"):
        if field in updates:
            value = updates[field]
            if field in ("description", "goal"):
                value = clean_optional(value)
            setattr(program, field, value)
    commit_or_conflict(db, "Could not update the program")
    return program_out(program)


@router.delete("/programs/{program_id}", status_code=204)
def delete_program(
    program_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    program = get_program(db, user, program_id)
    db.delete(program)
    db.commit()
    return Response(status_code=204)


@router.post("/programs/{program_id}/activate", response_model=ProgramSummaryOut)
def activate_program(
    program_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    program = get_program(db, user, program_id)
    if program.status == "active":
        return program_out(program)
    other = (
        db.query(WorkoutProgram.id)
        .filter(
            WorkoutProgram.user_id == user.id,
            WorkoutProgram.status == "active",
            WorkoutProgram.id != program.id,
        )
        .first()
    )
    if other is not None:
        raise HTTPException(
            409,
            "Another program is already active. Archive it before activating this one.",
        )
    program.status = "active"
    commit_or_conflict(
        db, "Another program is already active. Archive it first."
    )
    return program_out(program)


@router.post("/programs/{program_id}/archive", response_model=ProgramSummaryOut)
def archive_program(
    program_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    program = get_program(db, user, program_id)
    if program.status != "archived":
        program.status = "archived"
        db.commit()
    return program_out(program)


@router.post("/programs/{program_id}/weeks", status_code=201, response_model=WeekOut)
def create_week(
    program_id: int,
    body: WeekInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    program = get_program(db, user, program_id)
    _assert_week_fits(program, body.week_number)
    existing = (
        db.query(ProgramWeek.id)
        .filter_by(program_id=program.id, week_number=body.week_number)
        .first()
    )
    if existing is not None:
        raise HTTPException(409, "This week number already exists")
    week = ProgramWeek(
        program_id=program.id,
        week_number=body.week_number,
        name=clean_optional(body.name),
        week_type=body.week_type,
        notes=clean_optional(body.notes),
    )
    db.add(week)
    commit_or_conflict(db, "This week number already exists")
    return week_out(week)


@router.patch(
    "/programs/{program_id}/weeks/{week_id}", response_model=WeekOut
)
def update_week(
    program_id: int,
    week_id: int,
    body: WeekPatch,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    week = get_week(db, user, program_id, week_id)
    program = get_program(db, user, program_id)
    updates = body.model_dump(exclude_unset=True)
    for field in ("week_number", "week_type"):
        if field in updates and updates[field] is None:
            raise HTTPException(422, f"{field} cannot be null")
    if "week_number" in updates:
        _assert_week_fits(program, updates["week_number"])
        duplicate = (
            db.query(ProgramWeek.id)
            .filter(
                ProgramWeek.program_id == program.id,
                ProgramWeek.week_number == updates["week_number"],
                ProgramWeek.id != week.id,
            )
            .first()
        )
        if duplicate is not None:
            raise HTTPException(409, "This week number already exists")
    for field in ("week_number", "name", "week_type", "notes"):
        if field in updates:
            value = updates[field]
            if field in ("name", "notes"):
                value = clean_optional(value)
            setattr(week, field, value)
    commit_or_conflict(db, "This week number already exists")
    db.expire_all()
    return week_out(_week_detail(db, user, program_id, week.id))


@router.delete("/programs/{program_id}/weeks/{week_id}", status_code=204)
def delete_week(
    program_id: int,
    week_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    with lock_week_for_update(db, user, program_id, week_id) as week:
        db.delete(week)
        db.commit()
        return Response(status_code=204)


@router.post(
    "/programs/{program_id}/weeks/{week_id}/copy",
    status_code=201,
    response_model=WeekOut,
)
def copy_week(
    program_id: int,
    week_id: int,
    body: WeekCopyInput | None = None,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    program = get_program(db, user, program_id)
    with lock_week_for_update(db, user, program_id, week_id):
        source = _week_detail(db, user, program.id, week_id)
        target_number = body.target_week_number if body is not None else None
        if target_number is None:
            highest = (
                db.query(func.max(ProgramWeek.week_number))
                .filter(ProgramWeek.program_id == program.id)
                .scalar()
            )
            target_number = (highest or 0) + 1
        _assert_week_fits(program, target_number)
        duplicate = (
            db.query(ProgramWeek.id)
            .filter_by(program_id=program.id, week_number=target_number)
            .first()
        )
        if duplicate is not None:
            raise HTTPException(409, "This week number already exists")

        week = ProgramWeek(
            program_id=program.id,
            week_number=target_number,
            name=source.name,
            week_type=source.week_type,
            notes=source.notes,
        )
        db.add(week)
        db.flush()
        for entry in source.schedule_entries:
            copied_entry = ProgramScheduleEntry(
                program_week_id=week.id,
                day_of_week=entry.day_of_week,
                template_id=entry.template_id,
                title=entry.title,
                notes=entry.notes,
                sort_order=entry.sort_order,
            )
            db.add(copied_entry)
            db.flush()
            copy_snapshot(db, entry, copied_entry)
        commit_or_conflict(db, "Could not copy the week")
        db.expire_all()
        return week_out(_week_detail(db, user, program.id, week.id))


@router.get("/programs/{program_id}/schedule", response_model=ScheduleOut)
def get_schedule(
    program_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    program = get_program(db, user, program_id, detail=True)
    return {
        "program_id": program.id,
        "weeks": [week_out(week) for week in program.weeks],
    }


@router.put(
    "/programs/{program_id}/weeks/{week_id}/schedule",
    response_model=WeekOut,
)
def save_schedule(
    program_id: int,
    week_id: int,
    body: ScheduleInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    with lock_week_for_update(db, user, program_id, week_id):
        days = [entry.day_of_week for entry in body.entries]
        if len(days) != len(set(days)):
            raise HTTPException(422, "Each day_of_week can appear only once")

        template_ids = {
            entry.template_id
            for entry in body.entries
            if entry.template_id is not None
        }
        if template_ids:
            owned = {
                row[0]
                for row in (
                    db.query(WorkoutTemplate.id)
                    .filter(
                        WorkoutTemplate.user_id == user.id,
                        WorkoutTemplate.id.in_(template_ids),
                    )
                    .all()
                )
            }
            missing = sorted(template_ids - owned)
            if missing:
                raise HTTPException(404, "Template not found")

        existing_rows = (
            db.query(ProgramScheduleEntry)
            .options(
                selectinload(ProgramScheduleEntry.exercises).selectinload(
                    ScheduleEntryExercise.sets
                )
            )
            .filter(
                ProgramScheduleEntry.program_week_id == week_id
            )
            .all()
        )
        existing = {row.day_of_week: row for row in existing_rows}
        incoming_days = set()

        for item in body.entries:
            incoming_days.add(item.day_of_week)
            template = (
                get_template(db, user, item.template_id, detail=True)
                if item.template_id is not None
                else None
            )
            entry = existing.get(item.day_of_week)
            if entry is None:
                entry = ProgramScheduleEntry(
                    program_week_id=week_id,
                    day_of_week=item.day_of_week,
                    template_id=item.template_id,
                    title=clean_optional(item.title),
                    notes=clean_optional(item.notes),
                    sort_order=item.sort_order,
                )
                db.add(entry)
                db.flush()
                if template is not None:
                    snapshot_template(db, entry, template)
                continue
            if entry.template_id != item.template_id:
                clear_snapshot(db, entry)
                entry.template_id = item.template_id
                if template is not None:
                    snapshot_template(db, entry, template)
            entry.title = clean_optional(item.title)
            entry.notes = clean_optional(item.notes)
            entry.sort_order = item.sort_order

        for day, entry in existing.items():
            if day not in incoming_days:
                db.delete(entry)

        commit_or_conflict(db, "Could not save the schedule")
        db.expire_all()
        detail = _week_detail(db, user, program_id, week_id)
        return week_out(detail)


@router.get(
    "/programs/{program_id}/weeks/{week_id}/schedule/{entry_id}",
    response_model=ScheduleEntryDetailOut,
)
def get_schedule_entry_detail(
    program_id: int,
    week_id: int,
    entry_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    return schedule_entry_detail_out(
        _entry_detail(db, user, program_id, week_id, entry_id)
    )


@router.patch(
    "/programs/{program_id}/weeks/{week_id}/schedule/{entry_id}",
    response_model=ScheduleEntryDetailOut,
)
def update_schedule_entry(
    program_id: int,
    week_id: int,
    entry_id: int,
    body: ScheduleEntryPatch,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    with lock_week_for_update(db, user, program_id, week_id):
        entry = get_schedule_entry(db, user, program_id, week_id, entry_id)
        updates = body.model_dump(exclude_unset=True)
        if "sort_order" in updates and updates["sort_order"] is None:
            raise HTTPException(422, "sort_order cannot be null")
        if "title" in updates:
            updates["title"] = clean_optional(updates["title"])
        if "notes" in updates:
            updates["notes"] = clean_optional(updates["notes"])
        for field, value in updates.items():
            setattr(entry, field, value)
        commit_or_conflict(db, "Could not update the schedule entry")
        db.expire_all()
        return schedule_entry_detail_out(
            _entry_detail(db, user, program_id, week_id, entry_id)
        )


@router.post(
    "/programs/{program_id}/weeks/{week_id}/schedule/{entry_id}/exercises",
    status_code=201,
    response_model=ScheduleExerciseOut,
)
def add_schedule_exercise(
    program_id: int,
    week_id: int,
    entry_id: int,
    body: ScheduleExerciseInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    with lock_week_for_update(db, user, program_id, week_id):
        entry = get_schedule_entry(db, user, program_id, week_id, entry_id)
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
        row = ScheduleEntryExercise(
            schedule_entry_id=entry.id,
            source_exercise_id=body.exercise_id,
            exercise_name_snapshot=name,
            sort_order=(
                body.sort_order
                if body.sort_order is not None
                else next_snapshot_sort_order(db, entry.id)
            ),
            notes=clean_optional(body.notes),
            rest_seconds=body.rest_seconds,
        )
        db.add(row)
        commit_or_conflict(db, "Could not add the exercise")
        return _reload_schedule_exercise(
            db, user, program_id, week_id, entry_id, row.id
        )


@router.patch(
    "/programs/{program_id}/weeks/{week_id}/schedule/{entry_id}/exercises/{exercise_id}",
    response_model=ScheduleExerciseOut,
)
def update_schedule_exercise(
    program_id: int,
    week_id: int,
    entry_id: int,
    exercise_id: int,
    body: ScheduleExercisePatch,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    with lock_week_for_update(db, user, program_id, week_id):
        row = get_schedule_exercise(
            db, user, program_id, week_id, entry_id, exercise_id
        )
        updates = body.model_dump(exclude_unset=True)
        if "name" in updates and updates["name"] is None:
            raise HTTPException(422, "name cannot be null")
        for field in ("sort_order", "rest_seconds"):
            if field in updates and updates[field] is None:
                raise HTTPException(422, f"{field} cannot be null")
        if "name" in updates:
            updates["exercise_name_snapshot"] = updates.pop("name")
        if "notes" in updates:
            updates["notes"] = clean_optional(updates["notes"])
        for field, value in updates.items():
            setattr(row, field, value)
        commit_or_conflict(db, "Could not update the exercise")
        return _reload_schedule_exercise(
            db, user, program_id, week_id, entry_id, row.id
        )


@router.delete(
    "/programs/{program_id}/weeks/{week_id}/schedule/{entry_id}/exercises/{exercise_id}",
    status_code=204,
)
def delete_schedule_exercise(
    program_id: int,
    week_id: int,
    entry_id: int,
    exercise_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    with lock_week_for_update(db, user, program_id, week_id):
        row = get_schedule_exercise(
            db, user, program_id, week_id, entry_id, exercise_id
        )
        db.delete(row)
        db.commit()
        return Response(status_code=204)


@router.post(
    "/programs/{program_id}/weeks/{week_id}/schedule/{entry_id}/exercises/{exercise_id}/sets",
    status_code=201,
    response_model=ScheduleSetOut,
)
def add_schedule_set(
    program_id: int,
    week_id: int,
    entry_id: int,
    exercise_id: int,
    body: ScheduleSetInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    with lock_week_for_update(db, user, program_id, week_id):
        row = get_schedule_exercise(
            db, user, program_id, week_id, entry_id, exercise_id
        )
        _validate_rep_range(body.target_reps_min, body.target_reps_max)
        set_number = (
            body.set_number
            if body.set_number is not None
            else next_snapshot_set_number(db, row.id)
        )
        duplicate = (
            db.query(ScheduleEntrySet.id)
            .filter_by(schedule_entry_exercise_id=row.id, set_number=set_number)
            .first()
        )
        if duplicate is not None:
            raise HTTPException(409, "This set number already exists")
        item = ScheduleEntrySet(
            schedule_entry_exercise_id=row.id,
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
        return schedule_set_out(item)


@router.patch(
    "/programs/{program_id}/weeks/{week_id}/schedule/{entry_id}/exercises/{exercise_id}/sets/{set_id}",
    response_model=ScheduleSetOut,
)
def update_schedule_set(
    program_id: int,
    week_id: int,
    entry_id: int,
    exercise_id: int,
    set_id: int,
    body: ScheduleSetPatch,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    with lock_week_for_update(db, user, program_id, week_id):
        item = get_schedule_set(
            db, user, program_id, week_id, entry_id, exercise_id, set_id
        )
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
        return schedule_set_out(item)


@router.delete(
    "/programs/{program_id}/weeks/{week_id}/schedule/{entry_id}/exercises/{exercise_id}/sets/{set_id}",
    status_code=204,
)
def delete_schedule_set(
    program_id: int,
    week_id: int,
    entry_id: int,
    exercise_id: int,
    set_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    with lock_week_for_update(db, user, program_id, week_id):
        item = get_schedule_set(
            db, user, program_id, week_id, entry_id, exercise_id, set_id
        )
        db.delete(item)
        db.commit()
        return Response(status_code=204)
