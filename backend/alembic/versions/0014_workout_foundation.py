"""Workout foundation: exercises, programs, weeks, templates and schedule.

``0001_initial`` builds the schema from the current SQLAlchemy metadata, so a
fresh database may already contain every table below when this revision runs.
Every operation therefore inspects the live database first.  Only missing
tables, indexes and seed rows are added; existing rows are never rewritten or
deleted.

The revision is forward-only: downgrading would remove user-created programs,
templates and exercises, so it refuses and asks for a verified backup instead.
"""

from datetime import datetime, timezone

from alembic import op
import sqlalchemy as sa


revision = "0014_workout_foundation"
down_revision = "0013_daily_planner"
branch_labels = None
depends_on = None


MUSCLE_GROUPS = (
    ("chest", 10),
    ("back", 20),
    ("lats", 30),
    ("traps", 40),
    ("shoulders", 50),
    ("front_delts", 60),
    ("lateral_delts", 70),
    ("rear_delts", 80),
    ("biceps", 90),
    ("triceps", 100),
    ("forearms", 110),
    ("quadriceps", 120),
    ("hamstrings", 130),
    ("glutes", 140),
    ("calves", 150),
    ("abs", 160),
)


# English canonical names are data, not UI strings.  Muscle groups use stable
# keys; the frontend localizes those keys for UK/RU/EN.
SYSTEM_EXERCISES = (
    ("Bench Press", "barbell", "horizontal_push", "Barbell bench press.", ("chest",), ("triceps", "front_delts")),
    ("Incline Bench Press", "barbell", "horizontal_push", "Incline barbell press.", ("chest",), ("front_delts", "triceps")),
    ("Dumbbell Fly", "dumbbell", "isolation", "Flat dumbbell fly.", ("chest",), ("front_delts",)),
    ("Push-Up", "bodyweight", "horizontal_push", "Bodyweight push-up.", ("chest",), ("triceps", "front_delts")),
    ("Overhead Press", "barbell", "vertical_push", "Standing barbell overhead press.", ("front_delts",), ("triceps", "lateral_delts")),
    ("Lateral Raise", "dumbbell", "isolation", "Standing lateral raise.", ("lateral_delts",), ("traps",)),
    ("Pull-Up", "bodyweight", "vertical_pull", "Overhand-grip pull-up.", ("lats",), ("back", "biceps")),
    ("Lat Pulldown", "cable", "vertical_pull", "Seated lat pulldown.", ("lats",), ("back", "biceps")),
    ("Barbell Row", "barbell", "horizontal_pull", "Bent-over barbell row.", ("back",), ("lats", "biceps", "rear_delts")),
    ("Seated Cable Row", "cable", "horizontal_pull", "Seated cable row.", ("back",), ("lats", "biceps")),
    ("Face Pull", "cable", "horizontal_pull", "Rope face pull.", ("rear_delts",), ("traps", "back")),
    ("Barbell Curl", "barbell", "isolation", "Standing barbell curl.", ("biceps",), ("forearms",)),
    ("Hammer Curl", "dumbbell", "isolation", "Neutral-grip dumbbell curl.", ("biceps",), ("forearms",)),
    ("Triceps Pushdown", "cable", "isolation", "Cable triceps pushdown.", ("triceps",), ()),
    ("Skull Crusher", "barbell", "isolation", "Lying triceps extension.", ("triceps",), ()),
    ("Back Squat", "barbell", "squat", "High-bar back squat.", ("quadriceps",), ("glutes", "hamstrings", "abs")),
    ("Front Squat", "barbell", "squat", "Barbell front squat.", ("quadriceps",), ("glutes", "abs")),
    ("Romanian Deadlift", "barbell", "hinge", "Romanian deadlift.", ("hamstrings",), ("glutes", "back")),
    ("Conventional Deadlift", "barbell", "hinge", "Conventional deadlift.", ("hamstrings",), ("glutes", "back", "traps", "forearms")),
    ("Leg Press", "machine", "squat", "Machine leg press.", ("quadriceps",), ("glutes", "hamstrings")),
    ("Walking Lunge", "dumbbell", "lunge", "Dumbbell walking lunge.", ("quadriceps",), ("glutes", "hamstrings")),
    ("Leg Curl", "machine", "isolation", "Machine leg curl.", ("hamstrings",), ("calves",)),
    ("Leg Extension", "machine", "isolation", "Machine leg extension.", ("quadriceps",), ()),
    ("Standing Calf Raise", "machine", "isolation", "Standing calf raise.", ("calves",), ()),
    ("Hip Thrust", "barbell", "hinge", "Barbell hip thrust.", ("glutes",), ("hamstrings",)),
    ("Plank", "bodyweight", "isolation", "Front plank hold.", ("abs",), ()),
    ("Hanging Leg Raise", "bodyweight", "isolation", "Hanging leg raise.", ("abs",), ("forearms",)),
    ("Shrug", "dumbbell", "isolation", "Dumbbell shrug.", ("traps",), ("forearms",)),
    ("Rear Delt Fly", "dumbbell", "isolation", "Bent-over rear delt fly.", ("rear_delts",), ("traps", "back")),
)


def _inspector():
    return sa.inspect(op.get_bind())


def _tables():
    return set(_inspector().get_table_names())


def _columns(table):
    return {column["name"] for column in _inspector().get_columns(table)}


def _require(table, required):
    if table not in _tables():
        return False
    missing = required - _columns(table)
    if missing:
        raise RuntimeError(
            f"Cannot reconcile the Workout schema: {table} exists without "
            f"column(s) {', '.join(sorted(missing))}. Resolve the table "
            "manually; the migration will not rebuild user data."
        )
    return True


def _create_tables():
    tables = _tables()

    if not _require(
        "exercises",
        {"id", "user_id", "name", "description", "equipment", "movement_type",
         "is_system", "created_at", "updated_at"},
    ):
        op.create_table(
            "exercises",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=True),
            sa.Column("name", sa.String(120), nullable=False),
            sa.Column("description", sa.Text(), nullable=True),
            sa.Column("equipment", sa.String(40), nullable=True),
            sa.Column("movement_type", sa.String(40), nullable=True),
            sa.Column("is_system", sa.Boolean(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            sa.CheckConstraint(
                "(is_system AND user_id IS NULL) OR (NOT is_system AND user_id IS NOT NULL)",
                name="ck_exercises_ownership",
            ),
        )
        op.create_index("ix_exercises_user_id", "exercises", ["user_id"])
        op.create_index("ix_exercises_user_name", "exercises", ["user_id", "name"])
        op.create_index("ix_exercises_system_name", "exercises", ["is_system", "name"])
        op.create_index("ix_exercises_equipment", "exercises", ["equipment"])

    if not _require("muscle_groups", {"id", "key", "sort_order"}):
        op.create_table(
            "muscle_groups",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("key", sa.String(40), nullable=False, unique=True),
            sa.Column("sort_order", sa.Integer(), nullable=False),
        )

    if not _require(
        "exercise_muscle_groups",
        {"id", "exercise_id", "muscle_group_id", "role"},
    ):
        op.create_table(
            "exercise_muscle_groups",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("exercise_id", sa.Integer(), sa.ForeignKey("exercises.id", ondelete="CASCADE"), nullable=False),
            sa.Column("muscle_group_id", sa.Integer(), sa.ForeignKey("muscle_groups.id", ondelete="RESTRICT"), nullable=False),
            sa.Column("role", sa.String(10), nullable=False),
            sa.UniqueConstraint("exercise_id", "muscle_group_id", name="uq_exercise_muscle_groups"),
            sa.CheckConstraint(
                "role IN ('primary', 'secondary')",
                name="ck_exercise_muscle_groups_role",
            ),
        )
        op.create_index("ix_exercise_muscle_groups_exercise_id", "exercise_muscle_groups", ["exercise_id"])
        op.create_index("ix_exercise_muscle_groups_muscle", "exercise_muscle_groups", ["muscle_group_id"])

    if not _require(
        "workout_programs",
        {"id", "user_id", "name", "description", "goal", "duration_weeks",
         "start_date", "status", "created_at", "updated_at"},
    ):
        op.create_table(
            "workout_programs",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
            sa.Column("name", sa.String(120), nullable=False),
            sa.Column("description", sa.Text(), nullable=True),
            sa.Column("goal", sa.String(40), nullable=True),
            sa.Column("duration_weeks", sa.Integer(), nullable=False),
            sa.Column("start_date", sa.Date(), nullable=True),
            sa.Column("status", sa.String(16), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            sa.CheckConstraint(
                "status IN ('draft', 'active', 'completed', 'archived')",
                name="ck_workout_programs_status",
            ),
            sa.CheckConstraint(
                "duration_weeks BETWEEN 1 AND 104",
                name="ck_workout_programs_duration",
            ),
        )
        op.create_index("ix_workout_programs_user_id", "workout_programs", ["user_id"])
        op.create_index("ix_workout_programs_user_status", "workout_programs", ["user_id", "status"])

    indexes = {index["name"] for index in _inspector().get_indexes("workout_programs")} if "workout_programs" in _tables() else set()
    if "uq_workout_programs_active_user" not in indexes:
        op.create_index(
            "uq_workout_programs_active_user",
            "workout_programs",
            ["user_id"],
            unique=True,
            postgresql_where=sa.text("status = 'active'"),
            sqlite_where=sa.text("status = 'active'"),
        )

    if not _require(
        "program_weeks",
        {"id", "program_id", "week_number", "name", "week_type", "notes"},
    ):
        op.create_table(
            "program_weeks",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("program_id", sa.Integer(), sa.ForeignKey("workout_programs.id", ondelete="CASCADE"), nullable=False),
            sa.Column("week_number", sa.Integer(), nullable=False),
            sa.Column("name", sa.String(80), nullable=True),
            sa.Column("week_type", sa.String(16), nullable=False),
            sa.Column("notes", sa.Text(), nullable=True),
            sa.UniqueConstraint("program_id", "week_number", name="uq_program_weeks_number"),
            sa.CheckConstraint("week_number BETWEEN 1 AND 104", name="ck_program_weeks_number"),
            sa.CheckConstraint(
                "week_type IN ('normal', 'volume', 'intensity', 'deload', 'recovery', 'custom')",
                name="ck_program_weeks_type",
            ),
        )
        op.create_index("ix_program_weeks_program_id", "program_weeks", ["program_id"])

    if not _require(
        "workout_templates",
        {"id", "user_id", "name", "description", "created_at", "updated_at"},
    ):
        op.create_table(
            "workout_templates",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
            sa.Column("name", sa.String(120), nullable=False),
            sa.Column("description", sa.Text(), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        )
        op.create_index("ix_workout_templates_user_id", "workout_templates", ["user_id"])
        op.create_index("ix_workout_templates_user_name", "workout_templates", ["user_id", "name"])

    if not _require(
        "template_exercises",
        {"id", "template_id", "exercise_id", "sort_order", "notes", "rest_seconds",
         "created_at", "updated_at"},
    ):
        op.create_table(
            "template_exercises",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("template_id", sa.Integer(), sa.ForeignKey("workout_templates.id", ondelete="CASCADE"), nullable=False),
            sa.Column("exercise_id", sa.Integer(), sa.ForeignKey("exercises.id", ondelete="RESTRICT"), nullable=False),
            sa.Column("sort_order", sa.Integer(), nullable=False),
            sa.Column("notes", sa.Text(), nullable=True),
            sa.Column("rest_seconds", sa.Integer(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            sa.CheckConstraint("rest_seconds BETWEEN 0 AND 3600", name="ck_template_exercises_rest"),
        )
        op.create_index("ix_template_exercises_template_id", "template_exercises", ["template_id"])
        op.create_index("ix_template_exercises_exercise_id", "template_exercises", ["exercise_id"])
        op.create_index("ix_template_exercises_template_order", "template_exercises", ["template_id", "sort_order"])

    if not _require(
        "template_exercise_sets",
        {"id", "template_exercise_id", "set_number", "set_type", "target_reps_min",
         "target_reps_max", "target_weight", "target_rir", "target_rpe",
         "rest_seconds"},
    ):
        op.create_table(
            "template_exercise_sets",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("template_exercise_id", sa.Integer(), sa.ForeignKey("template_exercises.id", ondelete="CASCADE"), nullable=False),
            sa.Column("set_number", sa.Integer(), nullable=False),
            sa.Column("set_type", sa.String(10), nullable=False),
            sa.Column("target_reps_min", sa.Integer(), nullable=False),
            sa.Column("target_reps_max", sa.Integer(), nullable=False),
            sa.Column("target_weight", sa.Double(), nullable=True),
            sa.Column("target_rir", sa.Integer(), nullable=True),
            sa.Column("target_rpe", sa.Double(), nullable=True),
            sa.Column("rest_seconds", sa.Integer(), nullable=True),
            sa.UniqueConstraint("template_exercise_id", "set_number", name="uq_template_exercise_sets_number"),
            sa.CheckConstraint(
                "set_type IN ('warmup', 'working', 'drop', 'failure')",
                name="ck_template_exercise_sets_type",
            ),
            sa.CheckConstraint(
                "target_reps_min BETWEEN 1 AND 100 AND target_reps_max BETWEEN 1 AND 100",
                name="ck_template_exercise_sets_reps",
            ),
            sa.CheckConstraint("target_reps_min <= target_reps_max", name="ck_template_exercise_sets_rep_range"),
            sa.CheckConstraint(
                "target_weight IS NULL OR (target_weight >= 0 AND target_weight <= 1000)",
                name="ck_template_exercise_sets_weight",
            ),
            sa.CheckConstraint(
                "target_rir IS NULL OR (target_rir >= 0 AND target_rir <= 10)",
                name="ck_template_exercise_sets_rir",
            ),
            sa.CheckConstraint(
                "target_rpe IS NULL OR (target_rpe >= 1 AND target_rpe <= 10)",
                name="ck_template_exercise_sets_rpe",
            ),
            sa.CheckConstraint(
                "rest_seconds IS NULL OR (rest_seconds >= 0 AND rest_seconds <= 3600)",
                name="ck_template_exercise_sets_rest",
            ),
        )
        op.create_index("ix_template_exercise_sets_template_exercise_id", "template_exercise_sets", ["template_exercise_id"])

    if not _require(
        "program_schedule_entries",
        {"id", "program_week_id", "day_of_week", "template_id", "title", "notes",
         "sort_order"},
    ):
        op.create_table(
            "program_schedule_entries",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("program_week_id", sa.Integer(), sa.ForeignKey("program_weeks.id", ondelete="CASCADE"), nullable=False),
            sa.Column("day_of_week", sa.Integer(), nullable=False),
            sa.Column("template_id", sa.Integer(), sa.ForeignKey("workout_templates.id", ondelete="SET NULL"), nullable=True),
            sa.Column("title", sa.String(120), nullable=True),
            sa.Column("notes", sa.Text(), nullable=True),
            sa.Column("sort_order", sa.Integer(), nullable=False),
            sa.UniqueConstraint("program_week_id", "day_of_week", name="uq_program_schedule_day"),
            sa.CheckConstraint("day_of_week BETWEEN 1 AND 7", name="ck_program_schedule_day"),
        )
        op.create_index("ix_program_schedule_entries_program_week_id", "program_schedule_entries", ["program_week_id"])
        op.create_index("ix_program_schedule_entries_template_id", "program_schedule_entries", ["template_id"])


def _seed_muscle_groups():
    bind = op.get_bind()
    groups = sa.table(
        "muscle_groups",
        sa.column("id", sa.Integer),
        sa.column("key", sa.String),
        sa.column("sort_order", sa.Integer),
    )
    existing = {row[0] for row in bind.execute(sa.select(groups.c.key)).fetchall()}
    for key, order in MUSCLE_GROUPS:
        if key not in existing:
            bind.execute(
                groups.insert().values(key=key, sort_order=order)
            )


def _seed_exercises():
    bind = op.get_bind()
    exercises = sa.table(
        "exercises",
        sa.column("id", sa.Integer),
        sa.column("user_id", sa.Integer),
        sa.column("name", sa.String),
        sa.column("description", sa.Text),
        sa.column("equipment", sa.String),
        sa.column("movement_type", sa.String),
        sa.column("is_system", sa.Boolean),
        sa.column("created_at", sa.DateTime),
        sa.column("updated_at", sa.DateTime),
    )
    links = sa.table(
        "exercise_muscle_groups",
        sa.column("id", sa.Integer),
        sa.column("exercise_id", sa.Integer),
        sa.column("muscle_group_id", sa.Integer),
        sa.column("role", sa.String),
    )
    groups = sa.table(
        "muscle_groups",
        sa.column("id", sa.Integer),
        sa.column("key", sa.String),
    )

    group_ids = {
        row[0]: row[1]
        for row in bind.execute(sa.select(groups.c.key, groups.c.id)).fetchall()
    }
    now = datetime.now(timezone.utc)

    for name, equipment, movement, description, primary, secondary in SYSTEM_EXERCISES:
        exercise_id = bind.execute(
            sa.select(exercises.c.id).where(
                exercises.c.name == name,
                exercises.c.is_system.is_(True),
            )
        ).scalar_one_or_none()
        if exercise_id is None:
            bind.execute(
                exercises.insert().values(
                    user_id=None,
                    name=name,
                    description=description,
                    equipment=equipment,
                    movement_type=movement,
                    is_system=True,
                    created_at=now,
                    updated_at=now,
                )
            )
            exercise_id = bind.execute(
                sa.select(exercises.c.id).where(
                    exercises.c.name == name,
                    exercises.c.is_system.is_(True),
                )
            ).scalar_one()
        for role, keys in (("primary", primary), ("secondary", secondary)):
            for key in keys:
                group_id = group_ids.get(key)
                if group_id is None:
                    raise RuntimeError(
                        f"Workout seed data references an unknown muscle group: {key}"
                    )
                exists = bind.execute(
                    sa.select(links.c.id).where(
                        links.c.exercise_id == exercise_id,
                        links.c.muscle_group_id == group_id,
                    )
                ).first()
                if exists is None:
                    bind.execute(
                        links.insert().values(
                            exercise_id=exercise_id,
                            muscle_group_id=group_id,
                            role=role,
                        )
                    )


def upgrade() -> None:
    _create_tables()
    _seed_muscle_groups()
    _seed_exercises()


def downgrade() -> None:
    raise RuntimeError(
        "0014_workout_foundation is a forward-only, data-preserving migration. "
        "It may contain user-created programs, templates and exercises. "
        "Restore a verified database backup instead of downgrading."
    )
