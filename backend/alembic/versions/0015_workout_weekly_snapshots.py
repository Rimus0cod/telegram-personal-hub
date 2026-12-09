"""Weekly plan snapshots and Workout foundation reconciliation.

``0014`` already creates the foundation tables, but a non-transactional SQLite
DDL run can leave a table without its indexes.  This revision:

* adds the independent weekly snapshot tables;
* backfills every existing scheduled template into its own exercise/set copy;
* restores missing foundation and snapshot indexes;
* verifies required columns, unique constraints, check constraints and foreign
  keys, failing clearly on an incompatible structure;
* repairs partially missing Workout seed rows.

Existing schedule entries, programs and templates are never deleted or
rewritten.  The revision is forward-only.
"""

from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

from alembic import op
import sqlalchemy as sa


revision = "0015_workout_weekly_snapshots"
down_revision = "0014_workout_foundation"
branch_labels = None
depends_on = None


def _foundation_module():
    path = Path(__file__).with_name("0014_workout_foundation.py")
    spec = spec_from_file_location("_workout_foundation_0014", path)
    if spec is None or spec.loader is None:
        raise RuntimeError("Cannot load 0014_workout_foundation seed data")
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


_FOUNDATION = _foundation_module()
MUSCLE_GROUPS = _FOUNDATION.MUSCLE_GROUPS
SYSTEM_EXERCISES = _FOUNDATION.SYSTEM_EXERCISES


_FOUNDATION_COLUMNS = {
    "exercises": {
        "id", "user_id", "name", "description", "equipment", "movement_type",
        "is_system", "created_at", "updated_at",
    },
    "muscle_groups": {"id", "key", "sort_order"},
    "exercise_muscle_groups": {"id", "exercise_id", "muscle_group_id", "role"},
    "workout_programs": {
        "id", "user_id", "name", "description", "goal", "duration_weeks",
        "start_date", "status", "created_at", "updated_at",
    },
    "program_weeks": {
        "id", "program_id", "week_number", "name", "week_type", "notes",
    },
    "workout_templates": {
        "id", "user_id", "name", "description", "created_at", "updated_at",
    },
    "template_exercises": {
        "id", "template_id", "exercise_id", "sort_order", "notes",
        "rest_seconds", "created_at", "updated_at",
    },
    "template_exercise_sets": {
        "id", "template_exercise_id", "set_number", "set_type",
        "target_reps_min", "target_reps_max", "target_weight", "target_rir",
        "target_rpe", "rest_seconds",
    },
    "program_schedule_entries": {
        "id", "program_week_id", "day_of_week", "template_id", "title",
        "notes", "sort_order",
    },
}

_SNAPSHOT_COLUMNS = {
    "schedule_entry_exercises": {
        "id", "schedule_entry_id", "source_exercise_id",
        "exercise_name_snapshot", "sort_order", "notes", "rest_seconds",
        "created_at", "updated_at",
    },
    "schedule_entry_sets": {
        "id", "schedule_entry_exercise_id", "set_number", "set_type",
        "target_reps_min", "target_reps_max", "target_weight", "target_rir",
        "target_rpe", "rest_seconds",
    },
}

# name -> (columns, unique)
_EXPECTED_INDEXES = {
    "exercises": {
        "ix_exercises_user_id": (("user_id",), False),
        "ix_exercises_user_name": (("user_id", "name"), False),
        "ix_exercises_system_name": (("is_system", "name"), False),
        "ix_exercises_equipment": (("equipment",), False),
    },
    "exercise_muscle_groups": {
        "ix_exercise_muscle_groups_exercise_id": (("exercise_id",), False),
        "ix_exercise_muscle_groups_muscle": (("muscle_group_id",), False),
    },
    "workout_programs": {
        "ix_workout_programs_user_id": (("user_id",), False),
        "ix_workout_programs_user_status": (("user_id", "status"), False),
        "uq_workout_programs_active_user": (("user_id",), True),
    },
    "program_weeks": {
        "ix_program_weeks_program_id": (("program_id",), False),
    },
    "workout_templates": {
        "ix_workout_templates_user_id": (("user_id",), False),
        "ix_workout_templates_user_name": (("user_id", "name"), False),
    },
    "template_exercises": {
        "ix_template_exercises_template_id": (("template_id",), False),
        "ix_template_exercises_exercise_id": (("exercise_id",), False),
        "ix_template_exercises_template_order": (
            ("template_id", "sort_order"), False,
        ),
    },
    "template_exercise_sets": {
        "ix_template_exercise_sets_template_exercise_id": (
            ("template_exercise_id",), False,
        ),
    },
    "program_schedule_entries": {
        "ix_program_schedule_entries_program_week_id": (
            ("program_week_id",), False,
        ),
        "ix_program_schedule_entries_template_id": (("template_id",), False),
    },
    "schedule_entry_exercises": {
        "ix_schedule_entry_exercises_schedule_entry_id": (
            ("schedule_entry_id",), False,
        ),
        "ix_schedule_entry_exercises_source_exercise_id": (
            ("source_exercise_id",), False,
        ),
        "ix_schedule_entry_exercises_entry_order": (
            ("schedule_entry_id", "sort_order"), False,
        ),
    },
    "schedule_entry_sets": {
        "ix_schedule_entry_sets_schedule_entry_exercise_id": (
            ("schedule_entry_exercise_id",), False,
        ),
    },
}

_EXPECTED_UNIQUES = {
    "exercise_muscle_groups": {
        "uq_exercise_muscle_groups": ("exercise_id", "muscle_group_id"),
    },
    "program_weeks": {
        "uq_program_weeks_number": ("program_id", "week_number"),
    },
    "template_exercise_sets": {
        "uq_template_exercise_sets_number": (
            "template_exercise_id", "set_number",
        ),
    },
    "program_schedule_entries": {
        "uq_program_schedule_day": ("program_week_id", "day_of_week"),
    },
    "schedule_entry_sets": {
        "uq_schedule_entry_sets_number": (
            "schedule_entry_exercise_id", "set_number",
        ),
    },
}

_EXPECTED_CHECKS = {
    "exercises": {"ck_exercises_ownership"},
    "exercise_muscle_groups": {"ck_exercise_muscle_groups_role"},
    "workout_programs": {
        "ck_workout_programs_status", "ck_workout_programs_duration",
    },
    "program_weeks": {"ck_program_weeks_number", "ck_program_weeks_type"},
    "template_exercises": {"ck_template_exercises_rest"},
    "template_exercise_sets": {
        "ck_template_exercise_sets_type",
        "ck_template_exercise_sets_reps",
        "ck_template_exercise_sets_rep_range",
        "ck_template_exercise_sets_weight",
        "ck_template_exercise_sets_rir",
        "ck_template_exercise_sets_rpe",
        "ck_template_exercise_sets_rest",
    },
    "program_schedule_entries": {"ck_program_schedule_day"},
    "schedule_entry_exercises": {"ck_schedule_entry_exercises_rest"},
    "schedule_entry_sets": {
        "ck_schedule_entry_sets_type",
        "ck_schedule_entry_sets_reps",
        "ck_schedule_entry_sets_rep_range",
        "ck_schedule_entry_sets_weight",
        "ck_schedule_entry_sets_rir",
        "ck_schedule_entry_sets_rpe",
        "ck_schedule_entry_sets_rest",
    },
}

_EXPECTED_FKS = {
    "exercises": {(("user_id",), "users"): "CASCADE"},
    "exercise_muscle_groups": {
        (("exercise_id",), "exercises"): "CASCADE",
        (("muscle_group_id",), "muscle_groups"): "RESTRICT",
    },
    "workout_programs": {(("user_id",), "users"): "CASCADE"},
    "program_weeks": {
        (("program_id",), "workout_programs"): "CASCADE",
    },
    "workout_templates": {(("user_id",), "users"): "CASCADE"},
    "template_exercises": {
        (("template_id",), "workout_templates"): "CASCADE",
        (("exercise_id",), "exercises"): "RESTRICT",
    },
    "template_exercise_sets": {
        (("template_exercise_id",), "template_exercises"): "CASCADE",
    },
    "program_schedule_entries": {
        (("program_week_id",), "program_weeks"): "CASCADE",
        (("template_id",), "workout_templates"): "SET NULL",
    },
    "schedule_entry_exercises": {
        (("schedule_entry_id",), "program_schedule_entries"): "CASCADE",
        (("source_exercise_id",), "exercises"): "SET NULL",
    },
    "schedule_entry_sets": {
        (("schedule_entry_exercise_id",), "schedule_entry_exercises"): "CASCADE",
    },
}


def _inspector():
    return sa.inspect(op.get_bind())


def _tables():
    return set(_inspector().get_table_names())


def _columns(table):
    return {column["name"] for column in _inspector().get_columns(table)}


def _verify_columns(table, expected):
    missing = expected - _columns(table)
    if missing:
        raise RuntimeError(
            f"Workout schema reconciliation failed: {table} is missing "
            f"column(s) {', '.join(sorted(missing))}. Restore a verified "
            "backup; the migration will not rebuild user data."
        )


def _create_snapshot_tables():
    tables = _tables()

    if "schedule_entry_exercises" not in tables:
        op.create_table(
            "schedule_entry_exercises",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column(
                "schedule_entry_id", sa.Integer(),
                sa.ForeignKey("program_schedule_entries.id", ondelete="CASCADE"),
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
            sa.Column("rest_seconds", sa.Integer(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
            sa.CheckConstraint(
                "rest_seconds BETWEEN 0 AND 3600",
                name="ck_schedule_entry_exercises_rest",
            ),
        )

    if "schedule_entry_sets" not in tables:
        op.create_table(
            "schedule_entry_sets",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column(
                "schedule_entry_exercise_id", sa.Integer(),
                sa.ForeignKey(
                    "schedule_entry_exercises.id", ondelete="CASCADE"
                ),
                nullable=False,
            ),
            sa.Column("set_number", sa.Integer(), nullable=False),
            sa.Column("set_type", sa.String(10), nullable=False),
            sa.Column("target_reps_min", sa.Integer(), nullable=False),
            sa.Column("target_reps_max", sa.Integer(), nullable=False),
            sa.Column("target_weight", sa.Double(), nullable=True),
            sa.Column("target_rir", sa.Integer(), nullable=True),
            sa.Column("target_rpe", sa.Double(), nullable=True),
            sa.Column("rest_seconds", sa.Integer(), nullable=True),
            sa.UniqueConstraint(
                "schedule_entry_exercise_id", "set_number",
                name="uq_schedule_entry_sets_number",
            ),
            sa.CheckConstraint(
                "set_type IN ('warmup', 'working', 'drop', 'failure')",
                name="ck_schedule_entry_sets_type",
            ),
            sa.CheckConstraint(
                "target_reps_min BETWEEN 1 AND 100 AND target_reps_max BETWEEN 1 AND 100",
                name="ck_schedule_entry_sets_reps",
            ),
            sa.CheckConstraint(
                "target_reps_min <= target_reps_max",
                name="ck_schedule_entry_sets_rep_range",
            ),
            sa.CheckConstraint(
                "target_weight IS NULL OR (target_weight >= 0 AND target_weight <= 1000)",
                name="ck_schedule_entry_sets_weight",
            ),
            sa.CheckConstraint(
                "target_rir IS NULL OR (target_rir >= 0 AND target_rir <= 10)",
                name="ck_schedule_entry_sets_rir",
            ),
            sa.CheckConstraint(
                "target_rpe IS NULL OR (target_rpe >= 1 AND target_rpe <= 10)",
                name="ck_schedule_entry_sets_rpe",
            ),
            sa.CheckConstraint(
                "rest_seconds IS NULL OR (rest_seconds >= 0 AND rest_seconds <= 3600)",
                name="ck_schedule_entry_sets_rest",
            ),
        )


def _index_owners():
    owners = {}
    for table in _tables():
        if table == "alembic_version":
            continue
        for index in _inspector().get_indexes(table):
            name = index.get("name")
            if name:
                owners.setdefault(name, table)
    return owners


def _ensure_indexes():
    owners = _index_owners()
    tables = _tables()
    for table, expected in _EXPECTED_INDEXES.items():
        if table not in tables:
            raise RuntimeError(
                f"Workout schema reconciliation failed: table {table} is "
                "missing. Run the earlier migration or restore a backup."
            )
        actual = {
            index["name"]: (
                tuple(index.get("column_names") or ()),
                bool(index.get("unique")),
            )
            for index in _inspector().get_indexes(table)
        }
        for name, (columns, unique) in expected.items():
            owner = owners.get(name)
            if owner is not None and owner != table:
                raise RuntimeError(
                    f"Workout schema reconciliation failed: index {name} "
                    f"belongs to {owner}, expected {table}."
                )
            if name in actual:
                if actual[name] != (columns, unique):
                    raise RuntimeError(
                        f"Workout schema reconciliation failed: index {name} "
                        f"on {table} has {actual[name]}, expected "
                        f"{(columns, unique)}."
                    )
                continue
            kwargs = {"unique": unique}
            if name == "uq_workout_programs_active_user":
                kwargs["postgresql_where"] = sa.text("status = 'active'")
                kwargs["sqlite_where"] = sa.text("status = 'active'")
            op.create_index(name, table, list(columns), **kwargs)
            owners[name] = table


def _verify_unique_constraints():
    for table, expected in _EXPECTED_UNIQUES.items():
        actual = {
            constraint["name"]: tuple(constraint.get("column_names") or ())
            for constraint in _inspector().get_unique_constraints(table)
            if constraint.get("name")
        }
        for name, columns in expected.items():
            if actual.get(name) != columns:
                raise RuntimeError(
                    f"Workout schema reconciliation failed: unique constraint "
                    f"{name} on {table} is missing or has the wrong columns."
                )


def _verify_check_constraints():
    for table, expected in _EXPECTED_CHECKS.items():
        actual = {
            constraint["name"]
            for constraint in _inspector().get_check_constraints(table)
            if constraint.get("name")
        }
        missing = expected - actual
        if missing:
            raise RuntimeError(
                f"Workout schema reconciliation failed: {table} is missing "
                f"check constraint(s) {', '.join(sorted(missing))}. SQLite "
                "cannot add a CHECK constraint without rebuilding the table; "
                "restore a verified backup instead."
            )


def _verify_foreign_keys():
    for table, expected in _EXPECTED_FKS.items():
        actual = {}
        for fk in _inspector().get_foreign_keys(table):
            columns = tuple(fk.get("constrained_columns") or ())
            options = fk.get("options") or {}
            actual[columns] = (
                fk.get("referred_table"),
                (options.get("ondelete") or "").upper() or None,
            )
        for key, ondelete in expected.items():
            columns, referred_table = key
            found = actual.get(columns)
            if found is None or found[0] != referred_table:
                raise RuntimeError(
                    f"Workout schema reconciliation failed: foreign key "
                    f"{table}{columns} -> {referred_table} is missing."
                )
            actual_ondelete = found[1]
            if actual_ondelete is not None and actual_ondelete != ondelete:
                raise RuntimeError(
                    f"Workout schema reconciliation failed: foreign key "
                    f"{table}{columns} has ON DELETE {actual_ondelete}, "
                    f"expected {ondelete}."
                )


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
            bind.execute(groups.insert().values(key=key, sort_order=order))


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
    now = sa.func.now()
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


def _backfill_snapshots():
    bind = op.get_bind()
    entries = sa.table(
        "program_schedule_entries",
        sa.column("id", sa.Integer),
        sa.column("template_id", sa.Integer),
    )
    template_exercises = sa.table(
        "template_exercises",
        sa.column("id", sa.Integer),
        sa.column("template_id", sa.Integer),
        sa.column("exercise_id", sa.Integer),
        sa.column("sort_order", sa.Integer),
        sa.column("notes", sa.Text),
        sa.column("rest_seconds", sa.Integer),
    )
    template_sets = sa.table(
        "template_exercise_sets",
        sa.column("id", sa.Integer),
        sa.column("template_exercise_id", sa.Integer),
        sa.column("set_number", sa.Integer),
        sa.column("set_type", sa.String),
        sa.column("target_reps_min", sa.Integer),
        sa.column("target_reps_max", sa.Integer),
        sa.column("target_weight", sa.Double),
        sa.column("target_rir", sa.Integer),
        sa.column("target_rpe", sa.Double),
        sa.column("rest_seconds", sa.Integer),
    )
    exercises = sa.table(
        "exercises",
        sa.column("id", sa.Integer),
        sa.column("name", sa.String),
    )
    snapshot_exercises = sa.table(
        "schedule_entry_exercises",
        sa.column("id", sa.Integer),
        sa.column("schedule_entry_id", sa.Integer),
        sa.column("source_exercise_id", sa.Integer),
        sa.column("exercise_name_snapshot", sa.String),
        sa.column("sort_order", sa.Integer),
        sa.column("notes", sa.Text),
        sa.column("rest_seconds", sa.Integer),
        sa.column("created_at", sa.DateTime),
        sa.column("updated_at", sa.DateTime),
    )
    snapshot_sets = sa.table(
        "schedule_entry_sets",
        sa.column("id", sa.Integer),
        sa.column("schedule_entry_exercise_id", sa.Integer),
        sa.column("set_number", sa.Integer),
        sa.column("set_type", sa.String),
        sa.column("target_reps_min", sa.Integer),
        sa.column("target_reps_max", sa.Integer),
        sa.column("target_weight", sa.Double),
        sa.column("target_rir", sa.Integer),
        sa.column("target_rpe", sa.Double),
        sa.column("rest_seconds", sa.Integer),
    )
    now = sa.func.now()

    scheduled = bind.execute(
        sa.select(entries.c.id, entries.c.template_id)
        .where(entries.c.template_id.is_not(None))
        .order_by(entries.c.id)
    ).fetchall()
    for entry_id, template_id in scheduled:
        already = bind.execute(
            sa.select(snapshot_exercises.c.id)
            .where(snapshot_exercises.c.schedule_entry_id == entry_id)
            .limit(1)
        ).first()
        if already is not None:
            continue

        rows = bind.execute(
            sa.select(
                template_exercises.c.id,
                template_exercises.c.exercise_id,
                template_exercises.c.sort_order,
                template_exercises.c.notes,
                template_exercises.c.rest_seconds,
                exercises.c.name,
            )
            .select_from(
                template_exercises.outerjoin(
                    exercises,
                    exercises.c.id == template_exercises.c.exercise_id,
                )
            )
            .where(template_exercises.c.template_id == template_id)
            .order_by(
                template_exercises.c.sort_order, template_exercises.c.id
            )
        ).fetchall()
        for (
            template_exercise_id,
            exercise_id,
            sort_order,
            notes,
            rest_seconds,
            exercise_name,
        ) in rows:
            bind.execute(
                snapshot_exercises.insert().values(
                    schedule_entry_id=entry_id,
                    source_exercise_id=exercise_id,
                    exercise_name_snapshot=exercise_name or f"Exercise #{exercise_id}",
                    sort_order=sort_order,
                    notes=notes,
                    rest_seconds=rest_seconds,
                    created_at=now,
                    updated_at=now,
                )
            )
            snapshot_exercise_id = bind.execute(
                sa.select(sa.func.max(snapshot_exercises.c.id)).where(
                    snapshot_exercises.c.schedule_entry_id == entry_id
                )
            ).scalar_one()
            sets = bind.execute(
                sa.select(
                    template_sets.c.set_number,
                    template_sets.c.set_type,
                    template_sets.c.target_reps_min,
                    template_sets.c.target_reps_max,
                    template_sets.c.target_weight,
                    template_sets.c.target_rir,
                    template_sets.c.target_rpe,
                    template_sets.c.rest_seconds,
                )
                .where(
                    template_sets.c.template_exercise_id == template_exercise_id
                )
                .order_by(template_sets.c.set_number)
            ).fetchall()
            for set_row in sets:
                bind.execute(
                    snapshot_sets.insert().values(
                        schedule_entry_exercise_id=snapshot_exercise_id,
                        set_number=set_row[0],
                        set_type=set_row[1],
                        target_reps_min=set_row[2],
                        target_reps_max=set_row[3],
                        target_weight=set_row[4],
                        target_rir=set_row[5],
                        target_rpe=set_row[6],
                        rest_seconds=set_row[7],
                    )
                )


def upgrade() -> None:
    # Re-run 0014's idempotent table reconciliation so a table missing after a
    # partial SQLite DDL run is restored from the frozen foundation DDL.
    _FOUNDATION._create_tables()

    tables = _tables()
    for table in _FOUNDATION_COLUMNS:
        if table not in tables:
            raise RuntimeError(
                f"Workout schema reconciliation failed: foundation table "
                f"{table} is missing. Restore a verified backup or re-run "
                "0014_workout_foundation before upgrading."
            )
    for table, expected in _FOUNDATION_COLUMNS.items():
        _verify_columns(table, expected)
    _create_snapshot_tables()
    for table, expected in _SNAPSHOT_COLUMNS.items():
        _verify_columns(table, expected)
    _verify_unique_constraints()
    _verify_check_constraints()
    _verify_foreign_keys()
    _ensure_indexes()
    _seed_muscle_groups()
    _seed_exercises()
    _backfill_snapshots()


def downgrade() -> None:
    raise RuntimeError(
        "0015_workout_weekly_snapshots is a forward-only, data-preserving "
        "migration. It contains independent weekly plans; restore a verified "
        "backup instead of downgrading."
    )
