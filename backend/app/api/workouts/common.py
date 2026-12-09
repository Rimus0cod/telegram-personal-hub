"""Shared models, ownership checks and serializers for the Workout module."""

from contextlib import contextmanager
from datetime import date
import threading

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from app.models.models import (
    Exercise,
    ExerciseMuscleGroup,
    MuscleGroup,
    ProgramScheduleEntry,
    ProgramWeek,
    ScheduleEntryExercise,
    ScheduleEntrySet,
    TemplateExercise,
    TemplateExerciseSet,
    User,
    WorkoutProgram,
    WorkoutTemplate,
)


PROGRAM_STATUSES = frozenset({"draft", "active", "completed", "archived"})
WEEK_TYPES = frozenset(
    {"normal", "volume", "intensity", "deload", "recovery", "custom"}
)
SET_TYPES = frozenset({"warmup", "working", "drop", "failure"})
MUSCLE_ROLES = frozenset({"primary", "secondary"})


class StrictModel(BaseModel):
    """Reject unknown fields so clients cannot mass-assign server-owned values."""

    model_config = ConfigDict(extra="forbid")


def clean_name(value: str, field: str = "name") -> str:
    cleaned = value.strip()
    if not cleaned:
        raise HTTPException(422, f"{field} must not be empty")
    return cleaned


def clean_optional(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    return cleaned or None


def commit_or_conflict(db: Session, detail: str) -> None:
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, detail) from None


_WEEK_LOCKS: dict[int, threading.RLock] = {}
_WEEK_LOCKS_GUARD = threading.Lock()


def _week_lock(week_id: int) -> threading.RLock:
    with _WEEK_LOCKS_GUARD:
        return _WEEK_LOCKS.setdefault(week_id, threading.RLock())


@contextmanager
def lock_week_for_update(
    db: Session, user: User, program_id: int, week_id: int
):
    """Serialize one week's schedule mutations.

    PostgreSQL uses a row lock on the parent ``program_weeks`` row so separate
    workers and sessions cannot interleave.  SQLite ignores ``FOR UPDATE``, so
    a process-wide lock keyed by week id serializes the read-modify-write
    sequence while SQLite itself serializes writers at the database level.
    Ownership is checked inside the same protected section.
    """
    with _week_lock(week_id):
        db.expire_all()
        week = (
            db.query(ProgramWeek)
            .join(WorkoutProgram, ProgramWeek.program_id == WorkoutProgram.id)
            .filter(
                ProgramWeek.id == week_id,
                ProgramWeek.program_id == program_id,
                WorkoutProgram.user_id == user.id,
            )
            .with_for_update()
            .first()
        )
        if week is None:
            raise HTTPException(404, "Program week not found")
        yield week


def get_exercise(db: Session, user: User, exercise_id: int) -> Exercise:
    exercise = (
        db.query(Exercise)
        .options(
            selectinload(Exercise.muscle_groups).selectinload(
                ExerciseMuscleGroup.muscle_group
            )
        )
        .filter(
            Exercise.id == exercise_id,
            (Exercise.user_id == user.id) | Exercise.is_system.is_(True),
        )
        .first()
    )
    if exercise is None:
        raise HTTPException(404, "Exercise not found")
    return exercise


def get_owned_exercise(db: Session, user: User, exercise_id: int) -> Exercise:
    exercise = get_exercise(db, user, exercise_id)
    if exercise.is_system:
        raise HTTPException(403, "System exercises cannot be modified")
    return exercise


def get_program(
    db: Session, user: User, program_id: int, *, detail: bool = False
) -> WorkoutProgram:
    query = db.query(WorkoutProgram).filter(
        WorkoutProgram.id == program_id,
        WorkoutProgram.user_id == user.id,
    )
    if detail:
        query = query.options(*program_detail_options())
    program = query.first()
    if program is None:
        raise HTTPException(404, "Program not found")
    return program


def get_week(
    db: Session, user: User, program_id: int, week_id: int
) -> ProgramWeek:
    week = (
        db.query(ProgramWeek)
        .join(WorkoutProgram, ProgramWeek.program_id == WorkoutProgram.id)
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


def get_template(
    db: Session, user: User, template_id: int, *, detail: bool = False
) -> WorkoutTemplate:
    query = db.query(WorkoutTemplate).filter(
        WorkoutTemplate.id == template_id,
        WorkoutTemplate.user_id == user.id,
    )
    if detail:
        query = query.options(*template_detail_options())
    template = query.first()
    if template is None:
        raise HTTPException(404, "Template not found")
    return template


def get_template_exercise(
    db: Session, user: User, template_id: int, exercise_row_id: int
) -> TemplateExercise:
    row = (
        db.query(TemplateExercise)
        .join(WorkoutTemplate, TemplateExercise.template_id == WorkoutTemplate.id)
        .filter(
            TemplateExercise.id == exercise_row_id,
            TemplateExercise.template_id == template_id,
            WorkoutTemplate.user_id == user.id,
        )
        .first()
    )
    if row is None:
        raise HTTPException(404, "Template exercise not found")
    return row


def get_template_set(
    db: Session,
    user: User,
    template_id: int,
    exercise_row_id: int,
    set_id: int,
) -> TemplateExerciseSet:
    row = (
        db.query(TemplateExerciseSet)
        .join(
            TemplateExercise,
            TemplateExerciseSet.template_exercise_id == TemplateExercise.id,
        )
        .join(WorkoutTemplate, TemplateExercise.template_id == WorkoutTemplate.id)
        .filter(
            TemplateExerciseSet.id == set_id,
            TemplateExercise.id == exercise_row_id,
            TemplateExercise.template_id == template_id,
            WorkoutTemplate.user_id == user.id,
        )
        .first()
    )
    if row is None:
        raise HTTPException(404, "Template set not found")
    return row


def get_schedule_entry(
    db: Session, user: User, program_id: int, week_id: int, entry_id: int
) -> ProgramScheduleEntry:
    entry = (
        db.query(ProgramScheduleEntry)
        .join(ProgramWeek, ProgramScheduleEntry.program_week_id == ProgramWeek.id)
        .join(WorkoutProgram, ProgramWeek.program_id == WorkoutProgram.id)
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


def get_schedule_exercise(
    db: Session,
    user: User,
    program_id: int,
    week_id: int,
    entry_id: int,
    exercise_row_id: int,
) -> ScheduleEntryExercise:
    row = (
        db.query(ScheduleEntryExercise)
        .join(
            ProgramScheduleEntry,
            ScheduleEntryExercise.schedule_entry_id == ProgramScheduleEntry.id,
        )
        .join(ProgramWeek, ProgramScheduleEntry.program_week_id == ProgramWeek.id)
        .join(WorkoutProgram, ProgramWeek.program_id == WorkoutProgram.id)
        .filter(
            ScheduleEntryExercise.id == exercise_row_id,
            ScheduleEntryExercise.schedule_entry_id == entry_id,
            ProgramScheduleEntry.program_week_id == week_id,
            ProgramWeek.program_id == program_id,
            WorkoutProgram.user_id == user.id,
        )
        .first()
    )
    if row is None:
        raise HTTPException(404, "Schedule exercise not found")
    return row


def get_schedule_set(
    db: Session,
    user: User,
    program_id: int,
    week_id: int,
    entry_id: int,
    exercise_row_id: int,
    set_id: int,
) -> ScheduleEntrySet:
    row = (
        db.query(ScheduleEntrySet)
        .join(
            ScheduleEntryExercise,
            ScheduleEntrySet.schedule_entry_exercise_id == ScheduleEntryExercise.id,
        )
        .join(
            ProgramScheduleEntry,
            ScheduleEntryExercise.schedule_entry_id == ProgramScheduleEntry.id,
        )
        .join(ProgramWeek, ProgramScheduleEntry.program_week_id == ProgramWeek.id)
        .join(WorkoutProgram, ProgramWeek.program_id == WorkoutProgram.id)
        .filter(
            ScheduleEntrySet.id == set_id,
            ScheduleEntrySet.schedule_entry_exercise_id == exercise_row_id,
            ScheduleEntryExercise.schedule_entry_id == entry_id,
            ProgramScheduleEntry.program_week_id == week_id,
            ProgramWeek.program_id == program_id,
            WorkoutProgram.user_id == user.id,
        )
        .first()
    )
    if row is None:
        raise HTTPException(404, "Schedule set not found")
    return row


def clear_snapshot(db: Session, entry: ProgramScheduleEntry) -> None:
    for row in list(entry.exercises):
        db.delete(row)
    db.flush()


def snapshot_template(
    db: Session,
    entry: ProgramScheduleEntry,
    template: WorkoutTemplate,
) -> None:
    """Copy a template's current plan into an independent weekly snapshot."""
    for template_exercise in template.exercises:
        exercise_name = (
            template_exercise.exercise.name
            if template_exercise.exercise is not None
            else f"Exercise #{template_exercise.exercise_id}"
        )
        row = ScheduleEntryExercise(
            schedule_entry_id=entry.id,
            source_template_exercise_id=template_exercise.id,
            source_exercise_id=template_exercise.exercise_id,
            exercise_name_snapshot=exercise_name,
            sort_order=template_exercise.sort_order,
            notes=template_exercise.notes,
            rest_seconds=template_exercise.rest_seconds,
        )
        db.add(row)
        db.flush()
        for item in template_exercise.sets:
            db.add(
                ScheduleEntrySet(
                    schedule_entry_exercise_id=row.id,
                    set_number=item.set_number,
                    set_type=item.set_type,
                    target_reps_min=item.target_reps_min,
                    target_reps_max=item.target_reps_max,
                    target_weight=item.target_weight,
                    target_rir=item.target_rir,
                    target_rpe=item.target_rpe,
                    rest_seconds=item.rest_seconds,
                )
            )
    db.flush()


def copy_snapshot(
    db: Session,
    source: ProgramScheduleEntry,
    target: ProgramScheduleEntry,
) -> None:
    for source_exercise in source.exercises:
        row = ScheduleEntryExercise(
            schedule_entry_id=target.id,
            source_template_exercise_id=source_exercise.source_template_exercise_id,
            source_exercise_id=source_exercise.source_exercise_id,
            exercise_name_snapshot=source_exercise.exercise_name_snapshot,
            sort_order=source_exercise.sort_order,
            notes=source_exercise.notes,
            rest_seconds=source_exercise.rest_seconds,
        )
        db.add(row)
        db.flush()
        for item in source_exercise.sets:
            db.add(
                ScheduleEntrySet(
                    schedule_entry_exercise_id=row.id,
                    set_number=item.set_number,
                    set_type=item.set_type,
                    target_reps_min=item.target_reps_min,
                    target_reps_max=item.target_reps_max,
                    target_weight=item.target_weight,
                    target_rir=item.target_rir,
                    target_rpe=item.target_rpe,
                    rest_seconds=item.rest_seconds,
                )
            )
    db.flush()


def next_snapshot_sort_order(db: Session, entry_id: int) -> int:
    highest = (
        db.query(func.max(ScheduleEntryExercise.sort_order))
        .filter(ScheduleEntryExercise.schedule_entry_id == entry_id)
        .scalar()
    )
    return (highest or 0) + 1


def next_snapshot_set_number(db: Session, exercise_row_id: int) -> int:
    highest = (
        db.query(func.max(ScheduleEntrySet.set_number))
        .filter(ScheduleEntrySet.schedule_entry_exercise_id == exercise_row_id)
        .scalar()
    )
    return (highest or 0) + 1


def resolve_muscle_groups(
    db: Session, keys: list[str]
) -> list[MuscleGroup]:
    """Resolve stable keys, preserving request order and rejecting unknowns."""
    normalized = list(
        dict.fromkeys(key.strip().lower() for key in keys if key.strip())
    )
    if not normalized:
        return []
    rows = (
        db.query(MuscleGroup)
        .filter(MuscleGroup.key.in_(normalized))
        .all()
    )
    by_key = {row.key: row for row in rows}
    missing = [key for key in normalized if key not in by_key]
    if missing:
        raise HTTPException(422, f"Unknown muscle group: {missing[0]}")
    return [by_key[key] for key in normalized]


def replace_muscle_groups(
    db: Session, exercise: Exercise, primary: list[str], secondary: list[str]
) -> None:
    overlap = set(primary) & set(secondary)
    if overlap:
        raise HTTPException(
            422, f"Muscle group cannot be both primary and secondary: {sorted(overlap)[0]}"
        )
    resolved_primary = resolve_muscle_groups(db, primary)
    resolved_secondary = resolve_muscle_groups(db, secondary)
    db.query(ExerciseMuscleGroup).filter(
        ExerciseMuscleGroup.exercise_id == exercise.id
    ).delete(synchronize_session="fetch")
    db.flush()
    for group in resolved_primary:
        db.add(
            ExerciseMuscleGroup(
                exercise_id=exercise.id,
                muscle_group_id=group.id,
                role="primary",
            )
        )
    for group in resolved_secondary:
        db.add(
            ExerciseMuscleGroup(
                exercise_id=exercise.id,
                muscle_group_id=group.id,
                role="secondary",
            )
        )


def program_detail_options():
    return [
        selectinload(WorkoutProgram.weeks)
        .selectinload(ProgramWeek.schedule_entries)
        .selectinload(ProgramScheduleEntry.template),
        selectinload(WorkoutProgram.weeks)
        .selectinload(ProgramWeek.schedule_entries)
        .selectinload(ProgramScheduleEntry.exercises)
        .selectinload(ScheduleEntryExercise.sets),
    ]


def template_detail_options():
    return [
        selectinload(WorkoutTemplate.exercises).selectinload(
            TemplateExercise.sets
        ),
        selectinload(WorkoutTemplate.exercises)
        .selectinload(TemplateExercise.exercise)
        .selectinload(Exercise.muscle_groups)
        .selectinload(ExerciseMuscleGroup.muscle_group),
    ]


def exercise_out(exercise: Exercise) -> dict:
    groups = {"primary": [], "secondary": []}
    links = sorted(
        exercise.muscle_groups,
        key=lambda link: (
            link.muscle_group.sort_order if link.muscle_group else 0,
            link.muscle_group.key if link.muscle_group else "",
        ),
    )
    for link in links:
        if link.muscle_group is not None:
            groups[link.role].append(link.muscle_group.key)
    return {
        "id": exercise.id,
        "name": exercise.name,
        "description": exercise.description,
        "equipment": exercise.equipment,
        "movement_type": exercise.movement_type,
        "is_system": exercise.is_system,
        "muscle_groups": groups,
        "created_at": exercise.created_at,
        "updated_at": exercise.updated_at,
    }


def template_set_out(row: TemplateExerciseSet) -> dict:
    return {
        "id": row.id,
        "set_number": row.set_number,
        "set_type": row.set_type,
        "target_reps_min": row.target_reps_min,
        "target_reps_max": row.target_reps_max,
        "target_weight": row.target_weight,
        "target_rir": row.target_rir,
        "target_rpe": row.target_rpe,
        "rest_seconds": row.rest_seconds,
    }


def planned_summary(sets: list) -> dict:
    """All planned sets, working sets and known working tonnage.

    Warmups count toward ``planned_sets`` but not toward ``working_sets`` or
    ``planned_volume``.  A missing weight stays unknown and is reported through
    ``unknown_weight_sets`` instead of being treated as zero.
    """
    working = [row for row in sets if row.set_type != "warmup"]
    known = [
        row
        for row in working
        if row.target_weight is not None and row.target_reps_min is not None
    ]
    return {
        "planned_sets": len(sets),
        "working_sets": len(working),
        "planned_volume": sum(
            row.target_weight * row.target_reps_min for row in known
        ),
        "unknown_weight_sets": len(working) - len(known),
    }


def template_exercise_out(row: TemplateExercise) -> dict:
    exercise = row.exercise
    primary: list[str] = []
    if exercise is not None:
        primary = sorted(
            link.muscle_group.key
            for link in exercise.muscle_groups
            if link.role == "primary" and link.muscle_group is not None
        )
    return {
        "id": row.id,
        "exercise_id": row.exercise_id,
        "exercise_name": exercise.name if exercise else None,
        "exercise_is_system": bool(exercise.is_system) if exercise else False,
        "primary_muscle_groups": primary,
        "sort_order": row.sort_order,
        "notes": row.notes,
        "rest_seconds": row.rest_seconds,
        "sets": [template_set_out(item) for item in row.sets],
    }


def template_out(template: WorkoutTemplate, *, detail: bool = False) -> dict:
    exercises = list(template.exercises)
    all_sets = [item for row in exercises for item in row.sets]
    data = {
        "id": template.id,
        "name": template.name,
        "description": template.description,
        "exercise_count": len(exercises),
        "created_at": template.created_at,
        "updated_at": template.updated_at,
        **planned_summary(all_sets),
    }
    if detail:
        data["exercises"] = [template_exercise_out(row) for row in exercises]
    return data


def schedule_set_out(row: ScheduleEntrySet) -> dict:
    return {
        "id": row.id,
        "set_number": row.set_number,
        "set_type": row.set_type,
        "target_reps_min": row.target_reps_min,
        "target_reps_max": row.target_reps_max,
        "target_weight": row.target_weight,
        "target_rir": row.target_rir,
        "target_rpe": row.target_rpe,
        "rest_seconds": row.rest_seconds,
    }


def schedule_exercise_out(row: ScheduleEntryExercise) -> dict:
    return {
        "id": row.id,
        "source_template_exercise_id": row.source_template_exercise_id,
        "source_exercise_id": row.source_exercise_id,
        "exercise_name": row.exercise_name_snapshot,
        "sort_order": row.sort_order,
        "notes": row.notes,
        "rest_seconds": row.rest_seconds,
        "sets": [
            schedule_set_out(item)
            for item in sorted(row.sets, key=lambda item: item.set_number)
        ],
    }


def schedule_entry_out(entry: ProgramScheduleEntry) -> dict:
    template = entry.template
    exercises = list(entry.exercises)
    sets = [item for row in exercises for item in row.sets]
    return {
        "id": entry.id,
        "day_of_week": entry.day_of_week,
        "template_id": entry.template_id,
        "template_name": template.name if template is not None else None,
        "title": entry.title,
        "notes": entry.notes,
        "sort_order": entry.sort_order,
        "exercise_count": len(exercises),
        **planned_summary(sets),
    }


def schedule_entry_detail_out(entry: ProgramScheduleEntry) -> dict:
    data = schedule_entry_out(entry)
    data["exercises"] = [
        schedule_exercise_out(row)
        for row in sorted(
            entry.exercises, key=lambda row: (row.sort_order, row.id)
        )
    ]
    return data


def week_out(week: ProgramWeek) -> dict:
    return {
        "id": week.id,
        "week_number": week.week_number,
        "name": week.name,
        "week_type": week.week_type,
        "notes": week.notes,
        "schedule": [
            schedule_entry_out(entry)
            for entry in sorted(
                week.schedule_entries, key=lambda item: item.day_of_week
            )
        ],
    }


def program_out(program: WorkoutProgram, *, detail: bool = False) -> dict:
    data = {
        "id": program.id,
        "name": program.name,
        "description": program.description,
        "goal": program.goal,
        "duration_weeks": program.duration_weeks,
        "start_date": (
            program.start_date.isoformat()
            if isinstance(program.start_date, date)
            else program.start_date
        ),
        "status": program.status,
        "weeks_count": len(program.weeks),
        "created_at": program.created_at,
        "updated_at": program.updated_at,
    }
    if detail:
        data["weeks"] = [week_out(week) for week in program.weeks]
    return data
