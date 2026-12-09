"""Workout sessions: factual snapshots, actual results and history.

``0001_initial`` builds the schema from current metadata, so a fresh database
may already contain these tables.  The revision creates only missing tables and
indexes and never rewrites existing session data.  It is forward-only.
"""

from alembic import op
import sqlalchemy as sa


revision = "0017_workout_sessions"
down_revision = "0016_workout_integrity"
branch_labels = None
depends_on = None


_TABLES = {
    "workout_sessions": {
        "id", "user_id", "program_id", "program_week_id", "template_id",
        "name", "status", "started_at", "finished_at", "duration_seconds",
        "notes", "client_id", "created_at", "updated_at",
    },
    "workout_session_exercises": {
        "id", "session_id", "source_exercise_id", "exercise_name_snapshot",
        "sort_order", "notes", "status", "created_at", "updated_at",
    },
    "workout_session_sets": {
        "id", "session_exercise_id", "set_number", "set_type",
        "target_reps_min", "target_reps_max", "target_weight", "target_rir",
        "target_rpe", "actual_reps", "actual_weight", "actual_rir",
        "actual_rpe", "completed", "completed_at", "rest_seconds", "notes",
    },
}

_INDEXES = {
    "workout_sessions": {
        "ix_workout_sessions_user_id": (("user_id",), False, None),
        "ix_workout_sessions_program_id": (("program_id",), False, None),
        "ix_workout_sessions_program_week_id": (("program_week_id",), False, None),
        "ix_workout_sessions_template_id": (("template_id",), False, None),
        "ix_workout_sessions_user_status": (("user_id", "status"), False, None),
        "ix_workout_sessions_user_started": (("user_id", "started_at"), False, None),
        "uq_workout_sessions_user_client": (("user_id", "client_id"), True, None),
    },
    "workout_session_exercises": {
        "ix_workout_session_exercises_session_id": (("session_id",), False, None),
        "ix_workout_session_exercises_source_exercise_id": (
            ("source_exercise_id",), False, None,
        ),
        "ix_workout_session_exercises_session_order": (
            ("session_id", "sort_order"), False, None,
        ),
    },
    "workout_session_sets": {
        "ix_workout_session_sets_session_exercise_id": (
            ("session_exercise_id",), False, None,
        ),
        "uq_workout_session_sets_number": (
            ("session_exercise_id", "set_number"), True, None,
        ),
    },
}


def _inspector():
    return sa.inspect(op.get_bind())


def _tables():
    return set(_inspector().get_table_names())


def _columns(table):
    return {column["name"] for column in _inspector().get_columns(table)}


def _create_tables():
    tables = _tables()

    if "workout_sessions" not in tables:
        op.create_table(
            "workout_sessions",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column(
                "user_id", sa.Integer(),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "program_id", sa.Integer(),
                sa.ForeignKey("workout_programs.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column(
                "program_week_id", sa.Integer(),
                sa.ForeignKey("program_weeks.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column(
                "template_id", sa.Integer(),
                sa.ForeignKey("workout_templates.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("name", sa.String(120), nullable=False),
            sa.Column("status", sa.String(16), nullable=False),
            sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("duration_seconds", sa.Integer(), nullable=True),
            sa.Column("notes", sa.Text(), nullable=True),
            sa.Column("client_id", sa.String(36), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            sa.CheckConstraint(
                "status IN ('in_progress', 'completed', 'abandoned')",
                name="ck_workout_sessions_status",
            ),
            sa.CheckConstraint(
                "duration_seconds IS NULL OR duration_seconds >= 0",
                name="ck_workout_sessions_duration",
            ),
        )

    if "workout_session_exercises" not in tables:
        op.create_table(
            "workout_session_exercises",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column(
                "session_id", sa.Integer(),
                sa.ForeignKey("workout_sessions.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "source_exercise_id", sa.Integer(),
                sa.ForeignKey("exercises.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("exercise_name_snapshot", sa.String(120), nullable=False),
            sa.Column("sort_order", sa.Integer(), nullable=False),
            sa.Column("notes", sa.Text(), nullable=True),
            sa.Column("status", sa.String(16), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            sa.CheckConstraint(
                "status IN ('pending', 'completed', 'skipped')",
                name="ck_workout_session_exercises_status",
            ),
        )

    if "workout_session_sets" not in tables:
        op.create_table(
            "workout_session_sets",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column(
                "session_exercise_id", sa.Integer(),
                sa.ForeignKey(
                    "workout_session_exercises.id", ondelete="CASCADE"
                ),
                nullable=False,
            ),
            sa.Column("set_number", sa.Integer(), nullable=False),
            sa.Column("set_type", sa.String(10), nullable=False),
            sa.Column("target_reps_min", sa.Integer(), nullable=True),
            sa.Column("target_reps_max", sa.Integer(), nullable=True),
            sa.Column("target_weight", sa.Double(), nullable=True),
            sa.Column("target_rir", sa.Integer(), nullable=True),
            sa.Column("target_rpe", sa.Double(), nullable=True),
            sa.Column("actual_reps", sa.Integer(), nullable=True),
            sa.Column("actual_weight", sa.Double(), nullable=True),
            sa.Column("actual_rir", sa.Integer(), nullable=True),
            sa.Column("actual_rpe", sa.Double(), nullable=True),
            sa.Column("completed", sa.Boolean(), nullable=False),
            sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("rest_seconds", sa.Integer(), nullable=True),
            sa.Column("notes", sa.Text(), nullable=True),
            sa.UniqueConstraint(
                "session_exercise_id", "set_number",
                name="uq_workout_session_sets_number",
            ),
            sa.CheckConstraint(
                "set_type IN ('warmup', 'working', 'drop', 'failure')",
                name="ck_workout_session_sets_type",
            ),
            sa.CheckConstraint(
                "target_reps_min IS NULL OR target_reps_min BETWEEN 1 AND 100",
                name="ck_session_sets_target_reps_min",
            ),
            sa.CheckConstraint(
                "target_reps_max IS NULL OR target_reps_max BETWEEN 1 AND 100",
                name="ck_session_sets_target_reps_max",
            ),
            sa.CheckConstraint(
                "target_reps_min IS NULL OR target_reps_max IS NULL OR target_reps_min <= target_reps_max",
                name="ck_session_sets_target_rep_range",
            ),
            sa.CheckConstraint(
                "target_weight IS NULL OR (target_weight >= 0 AND target_weight <= 1000)",
                name="ck_session_sets_target_weight",
            ),
            sa.CheckConstraint(
                "target_rir IS NULL OR (target_rir >= 0 AND target_rir <= 10)",
                name="ck_session_sets_target_rir",
            ),
            sa.CheckConstraint(
                "target_rpe IS NULL OR (target_rpe >= 1 AND target_rpe <= 10)",
                name="ck_session_sets_target_rpe",
            ),
            sa.CheckConstraint(
                "actual_reps IS NULL OR actual_reps BETWEEN 0 AND 100",
                name="ck_session_sets_actual_reps",
            ),
            sa.CheckConstraint(
                "actual_weight IS NULL OR (actual_weight >= 0 AND actual_weight <= 1000)",
                name="ck_session_sets_actual_weight",
            ),
            sa.CheckConstraint(
                "actual_rir IS NULL OR (actual_rir >= 0 AND actual_rir <= 10)",
                name="ck_session_sets_actual_rir",
            ),
            sa.CheckConstraint(
                "actual_rpe IS NULL OR (actual_rpe >= 1 AND actual_rpe <= 10)",
                name="ck_session_sets_actual_rpe",
            ),
            sa.CheckConstraint(
                "rest_seconds IS NULL OR (rest_seconds >= 0 AND rest_seconds <= 3600)",
                name="ck_session_sets_rest",
            ),
            sa.CheckConstraint(
                "NOT completed OR actual_reps IS NOT NULL",
                name="ck_session_sets_completed_reps",
            ),
        )


def _ensure_indexes():
    tables = _tables()
    for table, expected in _INDEXES.items():
        if table not in tables:
            raise RuntimeError(
                f"Cannot add Workout session indexes: table {table} is missing."
            )
        actual = {
            index["name"]: (
                tuple(index.get("column_names") or ()),
                bool(index.get("unique")),
            )
            for index in _inspector().get_indexes(table)
        }
        for name, (columns, unique, _predicate) in expected.items():
            if name in actual:
                if actual[name] != (columns, unique):
                    raise RuntimeError(
                        f"Cannot reuse index {name} on {table}: it has "
                        f"{actual[name]}, expected {(columns, unique)}."
                    )
                continue
            op.create_index(name, table, list(columns), unique=unique)


def upgrade() -> None:
    _create_tables()
    tables = _tables()
    for table, required in _TABLES.items():
        if table not in tables:
            raise RuntimeError(
                f"Cannot add Workout sessions: table {table} is missing."
            )
        missing = required - _columns(table)
        if missing:
            raise RuntimeError(
                f"Cannot add Workout sessions: {table} is missing column(s) "
                f"{', '.join(sorted(missing))}."
            )
    _ensure_indexes()


def downgrade() -> None:
    raise RuntimeError(
        "0017_workout_sessions is a forward-only, data-preserving migration. "
        "It may contain completed workout history. Restore a verified backup "
        "instead of downgrading."
    )
