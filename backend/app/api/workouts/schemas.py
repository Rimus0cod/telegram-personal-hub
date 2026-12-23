"""Typed response schemas for the Workout API."""

from datetime import date, datetime

from pydantic import BaseModel, Field


class MuscleGroupOut(BaseModel):
    key: str
    sort_order: int


class ExerciseMuscleGroupsOut(BaseModel):
    primary: list[str] = Field(default_factory=list)
    secondary: list[str] = Field(default_factory=list)


class ExerciseOut(BaseModel):
    id: int
    name: str
    description: str | None
    equipment: str | None
    movement_type: str | None
    is_system: bool
    muscle_groups: ExerciseMuscleGroupsOut
    created_at: datetime
    updated_at: datetime


class ExerciseListOut(BaseModel):
    items: list[ExerciseOut]
    limit: int
    offset: int
    has_more: bool


class TemplateSetOut(BaseModel):
    id: int
    set_number: int
    set_type: str
    target_reps_min: int
    target_reps_max: int
    target_weight: float | None
    target_rir: int | None
    target_rpe: float | None
    rest_seconds: int | None


class TemplateExerciseOut(BaseModel):
    id: int
    exercise_id: int
    exercise_name: str | None
    exercise_is_system: bool
    primary_muscle_groups: list[str] = Field(default_factory=list)
    sort_order: int
    notes: str | None
    rest_seconds: int
    sets: list[TemplateSetOut] = Field(default_factory=list)


class TemplateSummaryOut(BaseModel):
    id: int
    name: str
    description: str | None
    exercise_count: int
    planned_sets: int
    working_sets: int
    planned_volume: float
    unknown_weight_sets: int
    created_at: datetime
    updated_at: datetime


class TemplateOut(TemplateSummaryOut):
    exercises: list[TemplateExerciseOut] = Field(default_factory=list)


class TemplateListOut(BaseModel):
    items: list[TemplateSummaryOut]
    limit: int
    offset: int
    has_more: bool


class ScheduleSetOut(BaseModel):
    id: int
    set_number: int
    set_type: str
    target_reps_min: int
    target_reps_max: int
    target_weight: float | None
    target_rir: int | None
    target_rpe: float | None
    rest_seconds: int | None


class ScheduleExerciseOut(BaseModel):
    id: int
    source_template_exercise_id: int | None
    source_exercise_id: int | None
    exercise_name: str
    sort_order: int
    notes: str | None
    rest_seconds: int
    sets: list[ScheduleSetOut] = Field(default_factory=list)


class ScheduleEntryOut(BaseModel):
    id: int
    day_of_week: int
    template_id: int | None
    template_name: str | None
    title: str | None
    notes: str | None
    sort_order: int
    exercise_count: int
    planned_sets: int
    working_sets: int
    planned_volume: float
    unknown_weight_sets: int


class ScheduleEntryDetailOut(ScheduleEntryOut):
    exercises: list[ScheduleExerciseOut] = Field(default_factory=list)


class WeekOut(BaseModel):
    id: int
    week_number: int
    name: str | None
    week_type: str
    notes: str | None
    schedule: list[ScheduleEntryOut] = Field(default_factory=list)


class ProgramSummaryOut(BaseModel):
    id: int
    name: str
    description: str | None
    goal: str | None
    duration_weeks: int
    start_date: date | None
    status: str
    weeks_count: int
    created_at: datetime
    updated_at: datetime


class ProgramOut(ProgramSummaryOut):
    weeks: list[WeekOut] = Field(default_factory=list)


class ProgramListOut(BaseModel):
    items: list[ProgramSummaryOut]
    limit: int
    offset: int
    has_more: bool


class ScheduleOut(BaseModel):
    program_id: int
    weeks: list[WeekOut] = Field(default_factory=list)


class SessionSetOut(BaseModel):
    id: int
    set_number: int
    set_type: str
    target_reps_min: int | None
    target_reps_max: int | None
    target_weight: float | None
    target_rir: int | None
    target_rpe: float | None
    actual_reps: int | None
    actual_weight: float | None
    actual_rir: int | None
    actual_rpe: float | None
    completed: bool
    completed_at: datetime | None
    rest_seconds: int | None
    notes: str | None


class SessionExerciseOut(BaseModel):
    id: int
    source_exercise_id: int | None
    exercise_name: str
    sort_order: int
    notes: str | None
    status: str
    sets: list[SessionSetOut] = Field(default_factory=list)


class SessionSummaryOut(BaseModel):
    id: int
    name: str
    status: str
    program_id: int | None
    program_week_id: int | None
    template_id: int | None
    started_at: datetime
    finished_at: datetime | None
    duration_seconds: int | None
    notes: str | None
    exercise_count: int
    planned_sets: int
    working_sets: int
    completed_sets: int
    planned_volume: float
    actual_volume: float
    unknown_planned_sets: int
    unknown_actual_sets: int
    created_at: datetime
    updated_at: datetime


class SessionOut(SessionSummaryOut):
    exercises: list[SessionExerciseOut] = Field(default_factory=list)


class SessionListOut(BaseModel):
    items: list[SessionSummaryOut]
    limit: int
    offset: int
    has_more: bool


class LatestCompletedSessionOut(BaseModel):
    id: int
    name: str
    started_at: datetime
    finished_at: datetime | None
    duration_seconds: int | None


class SessionOverviewSummaryOut(BaseModel):
    completed_sessions: int
    planned_working_sets: int
    completed_working_sets: int
    planned_volume: float
    actual_volume: float
    unknown_planned_sets: int
    unknown_actual_sets: int
    latest_completed: LatestCompletedSessionOut | None


class PreviousSetOut(BaseModel):
    set_number: int
    set_type: str
    actual_weight: float | None
    actual_reps: int | None
    actual_rir: int | None
    actual_rpe: float | None
    completed: bool
    completed_at: datetime | None


class PreviousExerciseResultOut(BaseModel):
    exercise_id: int | None
    previous_session_id: int | None = None
    previous_session_name: str | None = None
    previous_session_date: datetime | None = None
    sets: list[PreviousSetOut] = Field(default_factory=list)


class SessionExercisePreviousResultOut(PreviousExerciseResultOut):
    session_exercise_id: int


class SessionPreviousResultsOut(BaseModel):
    session_id: int
    items: list[SessionExercisePreviousResultOut] = Field(default_factory=list)


class ExerciseHistorySetOut(BaseModel):
    weight: float | None
    reps: int | None


class ExerciseHistoryPointOut(BaseModel):
    session_id: int
    date: datetime
    session_name: str
    max_weight: float | None
    best_reps: int | None
    estimated_1rm: float | None
    total_volume: float | None
    working_sets: int
    sets: list[ExerciseHistorySetOut] = Field(default_factory=list)


class ExerciseHistoryOut(BaseModel):
    exercise_id: int
    exercise_name: str
    points: list[ExerciseHistoryPointOut] = Field(default_factory=list)
