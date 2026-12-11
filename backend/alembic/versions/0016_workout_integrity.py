"""Workout integrity corrections: stable snapshot mapping and strict validation.

This forward-only revision:

* adds ``schedule_entry_exercises.source_template_exercise_id`` so retries can
  reconcile snapshots deterministically instead of matching by name;
* repairs the active-program partial unique index only after proving that no
  duplicate active programs exist;
* completes missing snapshot exercises and sets per source template exercise;
* validates column types, nullability, primary keys, unique constraints, CHECK
  expressions, foreign keys (including ON DELETE actions) and index predicates.

Existing snapshot edits are preserved.  No table is rebuilt and no user row is
deleted.  The revision is forward-only.
"""

import re

from alembic import op
import sqlalchemy as sa


revision = "0016_workout_integrity"
down_revision = "0015_workout_weekly_snapshots"
branch_labels = None
depends_on = None


ACTIVE_INDEX = "uq_workout_programs_active_user"
SOURCE_COLUMN = "source_template_exercise_id"
SOURCE_INDEX = "ix_schedule_entry_exercises_source_template_exercise_id"
SOURCE_UNIQUE = "uq_schedule_entry_exercises_source"


_FOUNDATION_COLUMNS = {
    "exercises": {
        "id": ("INTEGER", False),
        "user_id": ("INTEGER", True),
        "name": ("VARCHAR(120)", False),
        "description": ("TEXT", True),
        "equipment": ("VARCHAR(40)", True),
        "movement_type": ("VARCHAR(40)", True),
        "is_system": ("BOOLEAN", False),
        "created_at": ("TIMESTAMP", False),
        "updated_at": ("TIMESTAMP", False),
    },
    "muscle_groups": {
        "id": ("INTEGER", False),
        "key": ("VARCHAR(40)", False),
        "sort_order": ("INTEGER", False),
    },
    "exercise_muscle_groups": {
        "id": ("INTEGER", False),
        "exercise_id": ("INTEGER", False),
        "muscle_group_id": ("INTEGER", False),
        "role": ("VARCHAR(10)", False),
    },
    "workout_programs": {
        "id": ("INTEGER", False),
        "user_id": ("INTEGER", False),
        "name": ("VARCHAR(120)", False),
        "description": ("TEXT", True),
        "goal": ("VARCHAR(40)", True),
        "duration_weeks": ("INTEGER", False),
        "start_date": ("DATE", True),
        "status": ("VARCHAR(16)", False),
        "created_at": ("TIMESTAMP", False),
        "updated_at": ("TIMESTAMP", False),
    },
    "program_weeks": {
        "id": ("INTEGER", False),
        "program_id": ("INTEGER", False),
        "week_number": ("INTEGER", False),
        "name": ("VARCHAR(80)", True),
        "week_type": ("VARCHAR(16)", False),
        "notes": ("TEXT", True),
    },
    "workout_templates": {
        "id": ("INTEGER", False),
        "user_id": ("INTEGER", False),
        "name": ("VARCHAR(120)", False),
        "description": ("TEXT", True),
        "created_at": ("TIMESTAMP", False),
        "updated_at": ("TIMESTAMP", False),
    },
    "template_exercises": {
        "id": ("INTEGER", False),
        "template_id": ("INTEGER", False),
        "exercise_id": ("INTEGER", False),
        "sort_order": ("INTEGER", False),
        "notes": ("TEXT", True),
        "rest_seconds": ("INTEGER", False),
        "created_at": ("TIMESTAMP", False),
        "updated_at": ("TIMESTAMP", False),
    },
    "template_exercise_sets": {
        "id": ("INTEGER", False),
        "template_exercise_id": ("INTEGER", False),
        "set_number": ("INTEGER", False),
        "set_type": ("VARCHAR(10)", False),
        "target_reps_min": ("INTEGER", False),
        "target_reps_max": ("INTEGER", False),
        "target_weight": ("DOUBLE", True),
        "target_rir": ("INTEGER", True),
        "target_rpe": ("DOUBLE", True),
        "rest_seconds": ("INTEGER", True),
    },
    "program_schedule_entries": {
        "id": ("INTEGER", False),
        "program_week_id": ("INTEGER", False),
        "day_of_week": ("INTEGER", False),
        "template_id": ("INTEGER", True),
        "title": ("VARCHAR(120)", True),
        "notes": ("TEXT", True),
        "sort_order": ("INTEGER", False),
    },
    "schedule_entry_exercises": {
        "id": ("INTEGER", False),
        "schedule_entry_id": ("INTEGER", False),
        "source_template_exercise_id": ("INTEGER", True),
        "source_exercise_id": ("INTEGER", True),
        "exercise_name_snapshot": ("VARCHAR(120)", False),
        "sort_order": ("INTEGER", False),
        "notes": ("TEXT", True),
        "rest_seconds": ("INTEGER", False),
        "created_at": ("TIMESTAMP", False),
        "updated_at": ("TIMESTAMP", False),
    },
    "schedule_entry_sets": {
        "id": ("INTEGER", False),
        "schedule_entry_exercise_id": ("INTEGER", False),
        "set_number": ("INTEGER", False),
        "set_type": ("VARCHAR(10)", False),
        "target_reps_min": ("INTEGER", False),
        "target_reps_max": ("INTEGER", False),
        "target_weight": ("DOUBLE", True),
        "target_rir": ("INTEGER", True),
        "target_rpe": ("DOUBLE", True),
        "rest_seconds": ("INTEGER", True),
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
    "exercises": {
        "ck_exercises_ownership":
            "(is_system and user_id is null) or (not is_system and user_id is not null)",
    },
    "exercise_muscle_groups": {
        "ck_exercise_muscle_groups_role":
            "role in ('primary','secondary')",
    },
    "workout_programs": {
        "ck_workout_programs_status":
            "status in ('draft','active','completed','archived')",
        "ck_workout_programs_duration":
            "duration_weeks>=1 and duration_weeks<=104",
    },
    "program_weeks": {
        "ck_program_weeks_number": "week_number>=1 and week_number<=104",
        "ck_program_weeks_type":
            "week_type in ('normal','volume','intensity','deload','recovery','custom')",
    },
    "template_exercises": {
        "ck_template_exercises_rest":
            "rest_seconds>=0 and rest_seconds<=3600",
    },
    "template_exercise_sets": {
        "ck_template_exercise_sets_type":
            "set_type in ('warmup','working','drop','failure')",
        "ck_template_exercise_sets_reps":
            "target_reps_min>=1 and target_reps_min<=100 and "
            "target_reps_max>=1 and target_reps_max<=100",
        "ck_template_exercise_sets_rep_range":
            "target_reps_min<=target_reps_max",
        "ck_template_exercise_sets_weight":
            "target_weight is null or (target_weight>=0 and target_weight<=1000)",
        "ck_template_exercise_sets_rir":
            "target_rir is null or (target_rir>=0 and target_rir<=10)",
        "ck_template_exercise_sets_rpe":
            "target_rpe is null or (target_rpe>=1 and target_rpe<=10)",
        "ck_template_exercise_sets_rest":
            "rest_seconds is null or (rest_seconds>=0 and rest_seconds<=3600)",
    },
    "program_schedule_entries": {
        "ck_program_schedule_day": "day_of_week>=1 and day_of_week<=7",
    },
    "schedule_entry_exercises": {
        "ck_schedule_entry_exercises_rest":
            "rest_seconds>=0 and rest_seconds<=3600",
    },
    "schedule_entry_sets": {
        "ck_schedule_entry_sets_type":
            "set_type in ('warmup','working','drop','failure')",
        "ck_schedule_entry_sets_reps":
            "target_reps_min>=1 and target_reps_min<=100 and "
            "target_reps_max>=1 and target_reps_max<=100",
        "ck_schedule_entry_sets_rep_range":
            "target_reps_min<=target_reps_max",
        "ck_schedule_entry_sets_weight":
            "target_weight is null or (target_weight>=0 and target_weight<=1000)",
        "ck_schedule_entry_sets_rir":
            "target_rir is null or (target_rir>=0 and target_rir<=10)",
        "ck_schedule_entry_sets_rpe":
            "target_rpe is null or (target_rpe>=1 and target_rpe<=10)",
        "ck_schedule_entry_sets_rest":
            "rest_seconds is null or (rest_seconds>=0 and rest_seconds<=3600)",
    },
}

# (constrained columns, referred table, referred columns) -> ON DELETE
_EXPECTED_FKS = {
    "exercises": {(("user_id",), "users", ("id",)): "CASCADE"},
    "exercise_muscle_groups": {
        (("exercise_id",), "exercises", ("id",)): "CASCADE",
        (("muscle_group_id",), "muscle_groups", ("id",)): "RESTRICT",
    },
    "workout_programs": {(("user_id",), "users", ("id",)): "CASCADE"},
    "program_weeks": {
        (("program_id",), "workout_programs", ("id",)): "CASCADE",
    },
    "workout_templates": {(("user_id",), "users", ("id",)): "CASCADE"},
    "template_exercises": {
        (("template_id",), "workout_templates", ("id",)): "CASCADE",
        (("exercise_id",), "exercises", ("id",)): "RESTRICT",
    },
    "template_exercise_sets": {
        (("template_exercise_id",), "template_exercises", ("id",)): "CASCADE",
    },
    "program_schedule_entries": {
        (("program_week_id",), "program_weeks", ("id",)): "CASCADE",
        (("template_id",), "workout_templates", ("id",)): "SET NULL",
    },
    "schedule_entry_exercises": {
        (("schedule_entry_id",), "program_schedule_entries", ("id",)): "CASCADE",
        ((
            "source_template_exercise_id",
        ), "template_exercises", ("id",)): "SET NULL",
        (("source_exercise_id",), "exercises", ("id",)): "SET NULL",
    },
    "schedule_entry_sets": {
        ((
            "schedule_entry_exercise_id",
        ), "schedule_entry_exercises", ("id",)): "CASCADE",
    },
}

_EXPECTED_INDEXES = {
    "exercises": {
        "ix_exercises_user_id": (("user_id",), False, None),
        "ix_exercises_user_name": (("user_id", "name"), False, None),
        "ix_exercises_system_name": (("is_system", "name"), False, None),
        "ix_exercises_equipment": (("equipment",), False, None),
    },
    "exercise_muscle_groups": {
        "ix_exercise_muscle_groups_exercise_id": (("exercise_id",), False, None),
        "ix_exercise_muscle_groups_muscle": (("muscle_group_id",), False, None),
    },
    "workout_programs": {
        "ix_workout_programs_user_id": (("user_id",), False, None),
        "ix_workout_programs_user_status": (("user_id", "status"), False, None),
        ACTIVE_INDEX: (("user_id",), True, "status='active'"),
    },
    "program_weeks": {
        "ix_program_weeks_program_id": (("program_id",), False, None),
    },
    "workout_templates": {
        "ix_workout_templates_user_id": (("user_id",), False, None),
        "ix_workout_templates_user_name": (("user_id", "name"), False, None),
    },
    "template_exercises": {
        "ix_template_exercises_template_id": (("template_id",), False, None),
        "ix_template_exercises_exercise_id": (("exercise_id",), False, None),
        "ix_template_exercises_template_order": (
            ("template_id", "sort_order"), False, None,
        ),
    },
    "template_exercise_sets": {
        "ix_template_exercise_sets_template_exercise_id": (
            ("template_exercise_id",), False, None,
        ),
    },
    "program_schedule_entries": {
        "ix_program_schedule_entries_program_week_id": (
            ("program_week_id",), False, None,
        ),
        "ix_program_schedule_entries_template_id": (
            ("template_id",), False, None,
        ),
    },
    "schedule_entry_exercises": {
        "ix_schedule_entry_exercises_schedule_entry_id": (
            ("schedule_entry_id",), False, None,
        ),
        "ix_schedule_entry_exercises_source_exercise_id": (
            ("source_exercise_id",), False, None,
        ),
        SOURCE_INDEX: ((SOURCE_COLUMN,), False, None),
        "ix_schedule_entry_exercises_entry_order": (
            ("schedule_entry_id", "sort_order"), False, None,
        ),
        SOURCE_UNIQUE: (
            ("schedule_entry_id", SOURCE_COLUMN), True, None,
        ),
    },
    "schedule_entry_sets": {
        "ix_schedule_entry_sets_schedule_entry_exercise_id": (
            ("schedule_entry_exercise_id",), False, None,
        ),
    },
}


def _bind():
    return op.get_bind()


def _inspector():
    return sa.inspect(_bind())


def _tables():
    return set(_inspector().get_table_names())


def _columns(table):
    return {column["name"]: column for column in _inspector().get_columns(table)}


def _normalize_type(declared: str) -> str:
    value = declared.upper().replace(" ", "")
    if "DOUBLE" in value or "FLOAT" in value or "REAL" in value:
        return "DOUBLE"
    if "TIMESTAMP" in value or "DATETIME" in value:
        return "TIMESTAMP"
    if value.startswith("VARCHAR"):
        match = re.search(r"VARCHAR\((\d+)\)", value)
        return f"VARCHAR({match.group(1)})" if match else "VARCHAR"
    if value.startswith("CHARACTERVARYING"):
        match = re.search(r"CHARACTERVARYING\((\d+)\)", value)
        return f"VARCHAR({match.group(1)})" if match else "VARCHAR"
    if value.startswith("INTEGER") or value.startswith("BIGINT"):
        return "INTEGER"
    if value.startswith("BOOLEAN"):
        return "BOOLEAN"
    if value.startswith("TEXT"):
        return "TEXT"
    if value.startswith("DATE"):
        return "DATE"
    return value


_PG_TYPE_CAST_RE = re.compile(
    r"::(?:double\s+precision|character\s+varying|timestamp\s+with(?:out)?\s+time\s+zone|[a-z_]+)(?:\[\])?"
)


def _normalize_check(text: str) -> str:
    value = (text or "").lower()
    value = _PG_TYPE_CAST_RE.sub("", value)
    value = re.sub(
        r"([a-z_]+)\s*=\s*any\s*\(\s*\(*\s*array\[(.*?)\]\s*\)*\s*\)",
        lambda match: f"{match.group(1)} in ({match.group(2)})",
        value,
    )
    value = re.sub(
        r"([a-z_]+)\s+between\s+(-?\d+)\s+and\s+(-?\d+)",
        r"\1>=\2 and \1<=\3",
        value,
    )
    value = value.replace('"', "").replace("`", "")
    value = re.sub(r"\b[a-z_]+\s*\.\s*", "", value)
    value = re.sub(r"\s+", "", value)
    value = value.replace("(", "").replace(")", "")
    return value


def _normalize_predicate(text):
    if text is None:
        return None
    value = text.lower()
    match = re.search(r"\bwhere\b(.*)$", value, re.DOTALL)
    if match:
        value = match.group(1)
    value = _PG_TYPE_CAST_RE.sub("", value)
    value = value.replace('"', "").replace("`", "")
    value = re.sub(r"\s+", "", value)
    value = value.replace("(", "").replace(")", "")
    return value


def _index_definition(table: str, name: str):
    dialect = _bind().dialect.name
    if dialect == "sqlite":
        row = _bind().execute(
            sa.text(
                "SELECT sql FROM sqlite_master WHERE type='index' AND name=:name"
            ),
            {"name": name},
        ).first()
        return row[0] if row else None
    if dialect in ("postgresql", "postgres"):
        row = _bind().execute(
            sa.text(
                "SELECT indexdef FROM pg_indexes "
                "WHERE schemaname = current_schema() AND indexname = :name"
            ),
            {"name": name},
        ).first()
        return row[0] if row else None
    return None


def _index_owner(name: str):
    for table in _tables():
        if table == "alembic_version":
            continue
        for index in _inspector().get_indexes(table):
            if index.get("name") == name:
                return table
    return None


def _has_duplicate_active_programs() -> bool:
    duplicate = _bind().execute(
        sa.text(
            "SELECT user_id FROM workout_programs WHERE status='active' "
            "GROUP BY user_id HAVING COUNT(*) > 1 LIMIT 1"
        )
    ).first()
    return duplicate is not None


def _repair_active_index():
    table = "workout_programs"
    owner = _index_owner(ACTIVE_INDEX)
    actual_indexes = {
        index["name"]: (
            tuple(index.get("column_names") or ()),
            bool(index.get("unique")),
        )
        for index in _inspector().get_indexes(table)
    }
    expected = (("user_id",), True)
    definition = _index_definition(table, ACTIVE_INDEX)
    predicate_ok = _normalize_predicate(definition) == "status='active'"
    if owner == table and actual_indexes.get(ACTIVE_INDEX) == expected and predicate_ok:
        return
    if owner not in (None, table):
        raise RuntimeError(
            f"Workout integrity migration failed: index {ACTIVE_INDEX} "
            f"belongs to {owner}, expected {table}."
        )
    if _has_duplicate_active_programs():
        raise RuntimeError(
            "Workout integrity migration failed: duplicate active programs "
            "exist for one user, so the incorrect active-program index cannot "
            "be repaired safely. Resolve duplicates and restore a backup."
        )
    if owner == table:
        op.drop_index(ACTIVE_INDEX, table_name=table)
    op.create_index(
        ACTIVE_INDEX,
        table,
        ["user_id"],
        unique=True,
        postgresql_where=sa.text("status = 'active'"),
        sqlite_where=sa.text("status = 'active'"),
    )


def _source_column_table():
    metadata = sa.MetaData()
    return sa.Table(
        "schedule_entry_exercises",
        metadata,
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "schedule_entry_id",
            sa.Integer(),
            sa.ForeignKey(
                "program_schedule_entries.id",
                ondelete="CASCADE",
                name="fk_schedule_entry_exercises_entry",
            ),
            nullable=False,
        ),
        sa.Column("source_exercise_id", sa.Integer(), nullable=True),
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
        sa.ForeignKeyConstraint(
            ["source_exercise_id"],
            ["exercises.id"],
            ondelete="SET NULL",
            name="fk_schedule_entry_exercises_exercise",
        ),
    )


def _add_source_column():
    columns = _columns("schedule_entry_exercises")
    if SOURCE_COLUMN in columns:
        return
    column = sa.Column(
        SOURCE_COLUMN,
        sa.Integer(),
        sa.ForeignKey(
            "template_exercises.id",
            ondelete="SET NULL",
            name="fk_schedule_entry_exercises_source_template",
        ),
        nullable=True,
    )
    if _bind().dialect.name == "sqlite":
        # SQLite cannot ALTER-ADD a foreign key.  Batch copy-and-move uses an
        # explicit table definition (not reflection) so all existing named
        # constraints stay named and the ON DELETE action is preserved.
        with op.batch_alter_table(
            "schedule_entry_exercises",
            copy_from=_source_column_table(),
            recreate="always",
        ) as batch:
            batch.add_column(column)
    else:
        op.add_column("schedule_entry_exercises", column)


def _verify_columns(table, expected):
    columns = _columns(table)
    for name, (type_name, nullable) in expected.items():
        column = columns.get(name)
        if column is None:
            raise RuntimeError(
                f"Workout integrity migration failed: {table}.{name} is missing."
            )
        actual_type = _normalize_type(str(column["type"]))
        actual_nullable = bool(column["nullable"])
        if actual_type != type_name or actual_nullable != nullable:
            raise RuntimeError(
                f"Workout integrity migration failed: {table}.{name} has "
                f"{actual_type} nullable={actual_nullable}, expected "
                f"{type_name} nullable={nullable}."
            )
        if column.get("primary_key") and name != "id":
            raise RuntimeError(
                f"Workout integrity migration failed: unexpected primary key "
                f"column {table}.{name}."
            )
    pk = _inspector().get_pk_constraint(table).get("constrained_columns") or []
    if list(pk) != ["id"]:
        raise RuntimeError(
            f"Workout integrity migration failed: {table} primary key is "
            f"{pk}, expected ['id']."
        )


def _verify_unique_constraints():
    for table, expected in _EXPECTED_UNIQUES.items():
        actual = {
            item["name"]: tuple(item.get("column_names") or ())
            for item in _inspector().get_unique_constraints(table)
            if item.get("name")
        }
        for name, columns in expected.items():
            if actual.get(name) != columns:
                raise RuntimeError(
                    f"Workout integrity migration failed: unique constraint "
                    f"{name} on {table} is missing or wrong."
                )


def _verify_checks():
    for table, expected in _EXPECTED_CHECKS.items():
        actual = {
            item["name"]: _normalize_check(item.get("sqltext") or "")
            for item in _inspector().get_check_constraints(table)
            if item.get("name")
        }
        for name, expression in expected.items():
            if actual.get(name) != _normalize_check(expression):
                raise RuntimeError(
                    f"Workout integrity migration failed: check constraint "
                    f"{name} on {table} is missing or has a different "
                    f"expression. Found {actual.get(name)!r}."
                )


def _verify_foreign_keys():
    for table, expected in _EXPECTED_FKS.items():
        actual = {}
        for fk in _inspector().get_foreign_keys(table):
            key = (
                tuple(fk.get("constrained_columns") or ()),
                fk.get("referred_table"),
                tuple(fk.get("referred_columns") or ()),
            )
            ondelete = ((fk.get("options") or {}).get("ondelete") or "").upper()
            actual[key] = ondelete or None
        for key, expected_ondelete in expected.items():
            found = actual.get(key)
            if found != expected_ondelete:
                raise RuntimeError(
                    f"Workout integrity migration failed: foreign key "
                    f"{table}{key[0]} -> {key[1]}{key[2]} has ON DELETE "
                    f"{found or 'MISSING'}, expected {expected_ondelete}."
                )


def _verify_indexes():
    owners = {}
    for table in _tables():
        if table == "alembic_version":
            continue
        for index in _inspector().get_indexes(table):
            if index.get("name"):
                owners[index["name"]] = table
    for table, expected in _EXPECTED_INDEXES.items():
        actual = {
            index["name"]: (
                tuple(index.get("column_names") or ()),
                bool(index.get("unique")),
            )
            for index in _inspector().get_indexes(table)
        }
        for name, (columns, unique, predicate) in expected.items():
            owner = owners.get(name)
            if owner != table:
                raise RuntimeError(
                    f"Workout integrity migration failed: index {name} is "
                    f"missing on {table} or belongs to {owner}."
                )
            if actual.get(name) != (columns, unique):
                raise RuntimeError(
                    f"Workout integrity migration failed: index {name} on "
                    f"{table} has {actual.get(name)}, expected "
                    f"{(columns, unique)}."
                )
            if predicate is not None:
                definition = _index_definition(table, name)
                if _normalize_predicate(definition) != predicate:
                    raise RuntimeError(
                        f"Workout integrity migration failed: index {name} "
                        f"has predicate {_normalize_predicate(definition)!r}, "
                        f"expected {predicate!r}."
                    )
            elif name == ACTIVE_INDEX:
                raise RuntimeError("Unexpected active index definition")


def _snapshot_rows(entry_id):
    return _bind().execute(
        sa.text(
            "SELECT id, source_template_exercise_id, source_exercise_id, "
            "sort_order FROM schedule_entry_exercises "
            "WHERE schedule_entry_id=:entry_id ORDER BY sort_order, id"
        ),
        {"entry_id": entry_id},
    ).fetchall()


def _template_rows(template_id):
    return _bind().execute(
        sa.text(
            "SELECT te.id, te.exercise_id, te.sort_order, te.notes, "
            "te.rest_seconds, e.name "
            "FROM template_exercises te "
            "LEFT JOIN exercises e ON e.id = te.exercise_id "
            "WHERE te.template_id=:template_id ORDER BY te.sort_order, te.id"
        ),
        {"template_id": template_id},
    ).fetchall()


def _snapshot_sets(exercise_id):
    return _bind().execute(
        sa.text(
            "SELECT set_number FROM schedule_entry_sets "
            "WHERE schedule_entry_exercise_id=:exercise_id"
        ),
        {"exercise_id": exercise_id},
    ).fetchall()


def _insert_snapshot_exercise(entry_id, template_exercise, name):
    result = _bind().execute(
        sa.text(
            "INSERT INTO schedule_entry_exercises "
            "(schedule_entry_id, source_template_exercise_id, source_exercise_id, "
            "exercise_name_snapshot, sort_order, notes, rest_seconds, "
            "created_at, updated_at) "
            "VALUES (:entry_id, :template_exercise_id, :exercise_id, :name, "
            ":sort_order, :notes, :rest_seconds, CURRENT_TIMESTAMP, "
            "CURRENT_TIMESTAMP)"
        ),
        {
            "entry_id": entry_id,
            "template_exercise_id": template_exercise[0],
            "exercise_id": template_exercise[1],
            "name": name,
            "sort_order": template_exercise[2],
            "notes": template_exercise[3],
            "rest_seconds": template_exercise[4],
        },
    )
    return _bind().execute(
        sa.text(
            "SELECT id FROM schedule_entry_exercises "
            "WHERE schedule_entry_id=:entry_id "
            "AND source_template_exercise_id=:template_exercise_id"
        ),
        {
            "entry_id": entry_id,
            "template_exercise_id": template_exercise[0],
        },
    ).scalar_one()


def _backfill_snapshots():
    entries = _bind().execute(
        sa.text(
            "SELECT id, template_id FROM program_schedule_entries "
            "WHERE template_id IS NOT NULL ORDER BY id"
        )
    ).fetchall()
    for entry_id, template_id in entries:
        template_rows = _template_rows(template_id)
        template_ids = {row[0] for row in template_rows}
        snapshot_rows = _snapshot_rows(entry_id)
        by_source_template = {}
        for row in snapshot_rows:
            source_template_id = row[1]
            if source_template_id is not None:
                if source_template_id not in template_ids:
                    raise RuntimeError(
                        f"Workout integrity migration failed: schedule entry "
                        f"{entry_id} has a snapshot mapped to template "
                        f"exercise {source_template_id} outside template "
                        f"{template_id}. Resolve the mixed snapshot manually."
                    )
                if source_template_id in by_source_template:
                    raise RuntimeError(
                        f"Workout integrity migration failed: schedule entry "
                        f"{entry_id} has duplicate snapshots for template "
                        f"exercise {source_template_id}."
                    )
                by_source_template[source_template_id] = row
        unclaimed = [
            row for row in snapshot_rows if row[1] is None
        ]

        for template_row in template_rows:
            template_exercise_id = template_row[0]
            row = by_source_template.get(template_exercise_id)
            if row is None:
                candidates = [
                    item
                    for item in unclaimed
                    if item[2] == template_row[1]
                ]
                exact = [
                    item for item in candidates
                    if item[3] == template_row[2]
                ]
                chosen = None
                if len(exact) == 1:
                    chosen = exact[0]
                elif len(exact) > 1:
                    raise RuntimeError(
                        f"Workout integrity migration failed: ambiguous "
                        f"legacy snapshot mapping for schedule entry {entry_id} "
                        f"and template exercise {template_exercise_id}."
                    )
                elif len(candidates) == 1:
                    chosen = candidates[0]
                elif len(candidates) > 1:
                    raise RuntimeError(
                        f"Workout integrity migration failed: ambiguous "
                        f"legacy snapshot mapping for schedule entry {entry_id} "
                        f"and template exercise {template_exercise_id}."
                    )
                if chosen is not None:
                    _bind().execute(
                        sa.text(
                            "UPDATE schedule_entry_exercises "
                            "SET source_template_exercise_id=:template_exercise_id "
                            "WHERE id=:snapshot_id AND "
                            "source_template_exercise_id IS NULL"
                        ),
                        {
                            "template_exercise_id": template_exercise_id,
                            "snapshot_id": chosen[0],
                        },
                    )
                    unclaimed.remove(chosen)
                    snapshot_exercise_id = chosen[0]
                else:
                    name = template_row[5] or f"Exercise #{template_row[1]}"
                    snapshot_exercise_id = _insert_snapshot_exercise(
                        entry_id, template_row, name
                    )
            else:
                snapshot_exercise_id = row[0]

            existing_sets = {
                item[0] for item in _snapshot_sets(snapshot_exercise_id)
            }
            sets = _bind().execute(
                sa.text(
                    "SELECT set_number, set_type, target_reps_min, "
                    "target_reps_max, target_weight, target_rir, target_rpe, "
                    "rest_seconds FROM template_exercise_sets "
                    "WHERE template_exercise_id=:template_exercise_id "
                    "ORDER BY set_number"
                ),
                {"template_exercise_id": template_exercise_id},
            ).fetchall()
            for set_row in sets:
                if set_row[0] in existing_sets:
                    continue
                _bind().execute(
                    sa.text(
                        "INSERT INTO schedule_entry_sets "
                        "(schedule_entry_exercise_id, set_number, set_type, "
                        "target_reps_min, target_reps_max, target_weight, "
                        "target_rir, target_rpe, rest_seconds) "
                        "VALUES (:snapshot_exercise_id, :set_number, :set_type, "
                        ":target_reps_min, :target_reps_max, :target_weight, "
                        ":target_rir, :target_rpe, :rest_seconds)"
                    ),
                    {
                        "snapshot_exercise_id": snapshot_exercise_id,
                        "set_number": set_row[0],
                        "set_type": set_row[1],
                        "target_reps_min": set_row[2],
                        "target_reps_max": set_row[3],
                        "target_weight": set_row[4],
                        "target_rir": set_row[5],
                        "target_rpe": set_row[6],
                        "rest_seconds": set_row[7],
                    },
                )


def _ensure_snapshot_indexes():
    existing = {
        index["name"] for index in _inspector().get_indexes(
            "schedule_entry_exercises"
        )
    }
    for name, (columns, unique, _predicate) in _EXPECTED_INDEXES[
        "schedule_entry_exercises"
    ].items():
        if name == SOURCE_UNIQUE or name in existing:
            continue
        op.create_index(name, "schedule_entry_exercises", list(columns))
        existing.add(name)
    if SOURCE_UNIQUE not in existing:
        duplicate = _bind().execute(
            sa.text(
                "SELECT schedule_entry_id, source_template_exercise_id "
                "FROM schedule_entry_exercises "
                "WHERE source_template_exercise_id IS NOT NULL "
                "GROUP BY schedule_entry_id, source_template_exercise_id "
                "HAVING COUNT(*) > 1 LIMIT 1"
            )
        ).first()
        if duplicate is not None:
            raise RuntimeError(
                "Workout integrity migration failed: duplicate snapshot "
                "mappings prevent creating the unique source index."
            )
        op.create_index(
            SOURCE_UNIQUE,
            "schedule_entry_exercises",
            ["schedule_entry_id", SOURCE_COLUMN],
            unique=True,
        )


def upgrade() -> None:
    tables = _tables()
    for table in _FOUNDATION_COLUMNS:
        if table not in tables:
            raise RuntimeError(
                f"Workout integrity migration failed: table {table} is missing. "
                "Restore a verified backup or run 0015 first."
            )
    for table, expected in _FOUNDATION_COLUMNS.items():
        if table == "schedule_entry_exercises":
            _add_source_column()
            break
    for table, expected in _FOUNDATION_COLUMNS.items():
        _verify_columns(table, expected)
    _verify_unique_constraints()
    _verify_checks()
    _verify_foreign_keys()
    _repair_active_index()
    _backfill_snapshots()
    _ensure_snapshot_indexes()
    _verify_indexes()


def downgrade() -> None:
    raise RuntimeError(
        "0016_workout_integrity is a forward-only, data-preserving migration. "
        "Restore a verified database backup instead of downgrading."
    )
