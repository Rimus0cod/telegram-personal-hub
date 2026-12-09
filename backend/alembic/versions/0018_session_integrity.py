"""Workout session integrity: idempotency fingerprints and one active session.

This forward-only revision adds operation fingerprints for session/child
creation, a partial unique index allowing at most one ``in_progress`` session
per user, and strict structural validation of the 0017 session schema.

Existing history is preserved.  If a user already has multiple in-progress
sessions, the migration refuses and reports the affected user ids instead of
choosing or deleting one.
"""

from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

from alembic import op
import sqlalchemy as sa


revision = "0018_session_integrity"
down_revision = "0017_workout_sessions"
branch_labels = None
depends_on = None


def _previous_module():
    path = Path(__file__).with_name("0016_workout_integrity.py")
    spec = spec_from_file_location("_workout_integrity_0016", path)
    if spec is None or spec.loader is None:
        raise RuntimeError("Cannot load 0016 normalization helpers")
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


_PREVIOUS = _previous_module()
_normalize_type = _PREVIOUS._normalize_type
_normalize_check = _PREVIOUS._normalize_check
_normalize_predicate = _PREVIOUS._normalize_predicate


ACTIVE_INDEX = "uq_workout_sessions_active_user"
EXERCISE_OPERATION_INDEX = "uq_workout_session_exercises_operation"
SET_OPERATION_INDEX = "uq_workout_session_sets_operation"


_EXPECTED_COLUMNS = {
    "workout_sessions": {
        "id": ("INTEGER", False),
        "user_id": ("INTEGER", False),
        "program_id": ("INTEGER", True),
        "program_week_id": ("INTEGER", True),
        "template_id": ("INTEGER", True),
        "name": ("VARCHAR(120)", False),
        "status": ("VARCHAR(16)", False),
        "started_at": ("TIMESTAMP", False),
        "finished_at": ("TIMESTAMP", True),
        "duration_seconds": ("INTEGER", True),
        "notes": ("TEXT", True),
        "client_id": ("VARCHAR(36)", True),
        "client_fingerprint": ("VARCHAR(64)", True),
        "created_at": ("TIMESTAMP", False),
        "updated_at": ("TIMESTAMP", False),
    },
    "workout_session_exercises": {
        "id": ("INTEGER", False),
        "session_id": ("INTEGER", False),
        "source_exercise_id": ("INTEGER", True),
        "exercise_name_snapshot": ("VARCHAR(120)", False),
        "sort_order": ("INTEGER", False),
        "notes": ("TEXT", True),
        "status": ("VARCHAR(16)", False),
        "operation_key": ("VARCHAR(64)", True),
        "operation_fingerprint": ("VARCHAR(64)", True),
        "created_at": ("TIMESTAMP", False),
        "updated_at": ("TIMESTAMP", False),
    },
    "workout_session_sets": {
        "id": ("INTEGER", False),
        "session_exercise_id": ("INTEGER", False),
        "set_number": ("INTEGER", False),
        "set_type": ("VARCHAR(10)", False),
        "target_reps_min": ("INTEGER", True),
        "target_reps_max": ("INTEGER", True),
        "target_weight": ("DOUBLE", True),
        "target_rir": ("INTEGER", True),
        "target_rpe": ("DOUBLE", True),
        "actual_reps": ("INTEGER", True),
        "actual_weight": ("DOUBLE", True),
        "actual_rir": ("INTEGER", True),
        "actual_rpe": ("DOUBLE", True),
        "completed": ("BOOLEAN", False),
        "completed_at": ("TIMESTAMP", True),
        "rest_seconds": ("INTEGER", True),
        "notes": ("TEXT", True),
        "operation_key": ("VARCHAR(64)", True),
        "operation_fingerprint": ("VARCHAR(64)", True),
    },
}

_EXPECTED_UNIQUES = {
    "workout_session_sets": {
        "uq_workout_session_sets_number": (
            "session_exercise_id", "set_number",
        ),
    },
}

_EXPECTED_CHECKS = {
    "workout_sessions": {
        "ck_workout_sessions_status":
            "status in ('in_progress','completed','abandoned')",
        "ck_workout_sessions_duration":
            "duration_seconds is null or duration_seconds>=0",
    },
    "workout_session_exercises": {
        "ck_workout_session_exercises_status":
            "status in ('pending','completed','skipped')",
    },
    "workout_session_sets": {
        "ck_workout_session_sets_type":
            "set_type in ('warmup','working','drop','failure')",
        "ck_session_sets_target_reps_min":
            "target_reps_min is null or (target_reps_min>=1 and target_reps_min<=100)",
        "ck_session_sets_target_reps_max":
            "target_reps_max is null or (target_reps_max>=1 and target_reps_max<=100)",
        "ck_session_sets_target_rep_range":
            "target_reps_min is null or target_reps_max is null or target_reps_min<=target_reps_max",
        "ck_session_sets_target_weight":
            "target_weight is null or (target_weight>=0 and target_weight<=1000)",
        "ck_session_sets_target_rir":
            "target_rir is null or (target_rir>=0 and target_rir<=10)",
        "ck_session_sets_target_rpe":
            "target_rpe is null or (target_rpe>=1 and target_rpe<=10)",
        "ck_session_sets_actual_reps":
            "actual_reps is null or (actual_reps>=0 and actual_reps<=100)",
        "ck_session_sets_actual_weight":
            "actual_weight is null or (actual_weight>=0 and actual_weight<=1000)",
        "ck_session_sets_actual_rir":
            "actual_rir is null or (actual_rir>=0 and actual_rir<=10)",
        "ck_session_sets_actual_rpe":
            "actual_rpe is null or (actual_rpe>=1 and actual_rpe<=10)",
        "ck_session_sets_rest":
            "rest_seconds is null or (rest_seconds>=0 and rest_seconds<=3600)",
        "ck_session_sets_completed_reps":
            "not completed or actual_reps is not null",
    },
}

_EXPECTED_FKS = {
    "workout_sessions": {
        (("user_id",), "users", ("id",)): "CASCADE",
        (("program_id",), "workout_programs", ("id",)): "SET NULL",
        (("program_week_id",), "program_weeks", ("id",)): "SET NULL",
        (("template_id",), "workout_templates", ("id",)): "SET NULL",
    },
    "workout_session_exercises": {
        (("session_id",), "workout_sessions", ("id",)): "CASCADE",
        (("source_exercise_id",), "exercises", ("id",)): "SET NULL",
    },
    "workout_session_sets": {
        (("session_exercise_id",), "workout_session_exercises", ("id",)): "CASCADE",
    },
}

_EXPECTED_INDEXES = {
    "workout_sessions": {
        "ix_workout_sessions_user_id": (("user_id",), False, None),
        "ix_workout_sessions_program_id": (("program_id",), False, None),
        "ix_workout_sessions_program_week_id": (("program_week_id",), False, None),
        "ix_workout_sessions_template_id": (("template_id",), False, None),
        "ix_workout_sessions_user_status": (("user_id", "status"), False, None),
        "ix_workout_sessions_user_started": (("user_id", "started_at"), False, None),
        "uq_workout_sessions_user_client": (("user_id", "client_id"), True, None),
        ACTIVE_INDEX: (("user_id",), True, "status='in_progress'"),
    },
    "workout_session_exercises": {
        "ix_workout_session_exercises_session_id": (("session_id",), False, None),
        "ix_workout_session_exercises_source_exercise_id": (
            ("source_exercise_id",), False, None,
        ),
        "ix_workout_session_exercises_session_order": (
            ("session_id", "sort_order"), False, None,
        ),
        EXERCISE_OPERATION_INDEX: (("session_id", "operation_key"), True, None),
    },
    "workout_session_sets": {
        "ix_workout_session_sets_session_exercise_id": (
            ("session_exercise_id",), False, None,
        ),
        "uq_workout_session_sets_number": (
            ("session_exercise_id", "set_number"), True, None,
        ),
        SET_OPERATION_INDEX: (("session_exercise_id", "operation_key"), True, None),
    },
}


def _inspector():
    return sa.inspect(op.get_bind())


def _tables():
    return set(_inspector().get_table_names())


def _columns(table):
    return {column["name"]: column for column in _inspector().get_columns(table)}


def _index_definition(table, index_name):
    bind = op.get_bind()
    if bind.dialect.name == "sqlite":
        row = bind.execute(
            sa.text(
                "SELECT sql FROM sqlite_master WHERE type='index' AND name=:name"
            ),
            {"name": index_name},
        ).first()
        return row[0] if row else None
    row = bind.execute(
        sa.text(
            "SELECT indexdef FROM pg_indexes "
            "WHERE schemaname = current_schema() AND indexname = :name"
        ),
        {"name": index_name},
    ).first()
    return row[0] if row else None


def _add_columns():
    session_columns = _columns("workout_sessions")
    if "client_fingerprint" not in session_columns:
        op.add_column(
            "workout_sessions",
            sa.Column("client_fingerprint", sa.String(64), nullable=True),
        )
    exercise_columns = _columns("workout_session_exercises")
    if "operation_key" not in exercise_columns:
        op.add_column(
            "workout_session_exercises",
            sa.Column("operation_key", sa.String(64), nullable=True),
        )
    if "operation_fingerprint" not in exercise_columns:
        op.add_column(
            "workout_session_exercises",
            sa.Column("operation_fingerprint", sa.String(64), nullable=True),
        )
    set_columns = _columns("workout_session_sets")
    if "operation_key" not in set_columns:
        op.add_column(
            "workout_session_sets",
            sa.Column("operation_key", sa.String(64), nullable=True),
        )
    if "operation_fingerprint" not in set_columns:
        op.add_column(
            "workout_session_sets",
            sa.Column("operation_fingerprint", sa.String(64), nullable=True),
        )


def _verify_columns():
    for table, expected in _EXPECTED_COLUMNS.items():
        actual = _columns(table)
        for name, (type_name, nullable) in expected.items():
            column = actual.get(name)
            if column is None:
                raise RuntimeError(
                    f"Workout session integrity failed: {table}.{name} is missing."
                )
            actual_type = _normalize_type(str(column["type"]))
            actual_nullable = bool(column["nullable"])
            if actual_type != type_name or actual_nullable != nullable:
                raise RuntimeError(
                    f"Workout session integrity failed: {table}.{name} has "
                    f"{actual_type} nullable={actual_nullable}, expected "
                    f"{type_name} nullable={nullable}."
                )
        pk = _inspector().get_pk_constraint(table).get("constrained_columns") or []
        if list(pk) != ["id"]:
            raise RuntimeError(
                f"Workout session integrity failed: {table} primary key is "
                f"{pk}, expected ['id']."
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
                    f"Workout session integrity failed: check {name} on "
                    f"{table} is missing or has a different expression."
                )


def _verify_fks():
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
        for key, expected_action in expected.items():
            if actual.get(key) != expected_action:
                raise RuntimeError(
                    f"Workout session integrity failed: foreign key "
                    f"{table}{key[0]} -> {key[1]}{key[2]} has ON DELETE "
                    f"{actual.get(key) or 'MISSING'}, expected {expected_action}."
                )


def _verify_uniques():
    for table, expected in _EXPECTED_UNIQUES.items():
        actual = {
            item["name"]: tuple(item.get("column_names") or ())
            for item in _inspector().get_unique_constraints(table)
            if item.get("name")
        }
        for name, columns in expected.items():
            if actual.get(name) != columns:
                raise RuntimeError(
                    f"Workout session integrity failed: unique constraint "
                    f"{name} on {table} is missing or wrong."
                )


def _check_duplicate_active_sessions():
    duplicate = op.get_bind().execute(
        sa.text(
            "SELECT user_id, COUNT(*) AS active_count "
            "FROM workout_sessions WHERE status='in_progress' "
            "GROUP BY user_id HAVING COUNT(*) > 1 "
            "ORDER BY user_id"
        )
    ).fetchall()
    if duplicate:
        users = ", ".join(str(row[0]) for row in duplicate)
        raise RuntimeError(
            "Workout session integrity failed: multiple in-progress sessions "
            f"exist for user id(s): {users}. Resolve them manually; the "
            "migration will not delete or merge workout history."
        )


def _ensure_indexes():
    owned = {}
    for table in _tables():
        if table == "alembic_version":
            continue
        for index in _inspector().get_indexes(table):
            if index.get("name"):
                owned[index["name"]] = table
    for table, expected in _EXPECTED_INDEXES.items():
        actual = {
            index["name"]: (
                tuple(index.get("column_names") or ()),
                bool(index.get("unique")),
            )
            for index in _inspector().get_indexes(table)
        }
        for name, (columns, unique, predicate) in expected.items():
            owner = owned.get(name)
            if owner is not None and owner != table:
                raise RuntimeError(
                    f"Workout session integrity failed: index {name} belongs "
                    f"to {owner}, expected {table}."
                )
            if name in actual:
                if actual[name] != (columns, unique):
                    raise RuntimeError(
                        f"Workout session integrity failed: index {name} on "
                        f"{table} has {actual[name]}, expected {(columns, unique)}."
                    )
                if predicate is not None:
                    definition = _index_definition(table, name)
                    if _normalize_predicate(definition) != predicate:
                        raise RuntimeError(
                            f"Workout session integrity failed: index {name} "
                            f"has predicate {_normalize_predicate(definition)!r}, "
                            f"expected {predicate!r}."
                        )
                continue
            kwargs = {"unique": unique}
            if name == ACTIVE_INDEX:
                kwargs["postgresql_where"] = sa.text("status = 'in_progress'")
                kwargs["sqlite_where"] = sa.text("status = 'in_progress'")
            op.create_index(name, table, list(columns), **kwargs)


def upgrade() -> None:
    tables = _tables()
    for table in _EXPECTED_COLUMNS:
        if table not in tables:
            raise RuntimeError(
                f"Workout session integrity failed: table {table} is missing."
            )
    _add_columns()
    _verify_columns()
    _verify_checks()
    _verify_fks()
    _verify_uniques()
    _check_duplicate_active_sessions()
    _ensure_indexes()


def downgrade() -> None:
    raise RuntimeError(
        "0018_session_integrity is forward-only and preserves workout "
        "history. Restore a verified backup instead of downgrading."
    )
