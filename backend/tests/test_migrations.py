"""Regression tests for the forward-only Nutrition schema reconciliation.

The tests run Alembic in a subprocess against disposable databases. This keeps
``app.core.config`` (which reads ``DATABASE_URL`` at import time) isolated from
the developer's environment and exercises the same command used in Docker.
"""

import os
import sqlite3
import subprocess
import sys
import uuid
from pathlib import Path

import pytest


BACKEND_DIR = Path(__file__).resolve().parents[1]
HEAD = "0024_pro_and_ai_usage"
LEGACY_REVISION = "0002_add_last_city"


def _run_alembic(database_url, *args):
    env = os.environ.copy()
    env["DATABASE_URL"] = database_url
    return subprocess.run(
        [sys.executable, "-m", "alembic", "-c", "alembic.ini", *args],
        cwd=BACKEND_DIR,
        env=env,
        capture_output=True,
        text=True,
        timeout=180,
    )


def _sqlite_url(path):
    return f"sqlite:///{Path(path).as_posix()}"


def _assert_ok(result):
    assert result.returncode == 0, (
        f"alembic exited with {result.returncode}\n"
        f"stdout:\n{result.stdout}\nstderr:\n{result.stderr}"
    )


def _upgrade(path):
    result = _run_alembic(_sqlite_url(path), "upgrade", "head")
    _assert_ok(result)
    return result


def _execute_script(path, script):
    connection = sqlite3.connect(path)
    try:
        connection.executescript(script)
        connection.commit()
    finally:
        connection.close()


def _query(path, sql, parameters=()):
    connection = sqlite3.connect(path)
    try:
        return connection.execute(sql, parameters).fetchall()
    finally:
        connection.close()


def _columns(path, table):
    return {row[1] for row in _query(path, f"PRAGMA table_info({table})")}


def _tables(path):
    return {
        row[0] for row in _query(
            path, "SELECT name FROM sqlite_master WHERE type='table'")
    }


def _indexes(path):
    return {
        row[0] for row in _query(
            path, "SELECT name FROM sqlite_master WHERE type='index'")
    }


def _version(path):
    return _query(path, "SELECT version_num FROM alembic_version")[0][0]


_CORE_LEGACY_SQL = """
CREATE TABLE users (
    id INTEGER NOT NULL PRIMARY KEY,
    telegram_id BIGINT NOT NULL,
    username VARCHAR(64),
    first_name VARCHAR(128) NOT NULL,
    last_name VARCHAR(128),
    last_city VARCHAR(120),
    created_at DATETIME NOT NULL
);
CREATE UNIQUE INDEX ix_users_telegram_id ON users (telegram_id);

CREATE TABLE notes (
    id INTEGER NOT NULL PRIMARY KEY,
    user_id INTEGER NOT NULL,
    title VARCHAR(200) NOT NULL,
    content TEXT NOT NULL,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE CASCADE
);
CREATE INDEX ix_notes_user_id ON notes (user_id);
CREATE INDEX ix_notes_user_updated ON notes (user_id, updated_at);

CREATE TABLE tasks (
    id INTEGER NOT NULL PRIMARY KEY,
    user_id INTEGER NOT NULL,
    title VARCHAR(200) NOT NULL,
    description TEXT NOT NULL,
    completed BOOLEAN NOT NULL,
    priority VARCHAR(10) NOT NULL,
    due_date DATETIME,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE CASCADE
);
CREATE INDEX ix_tasks_user_id ON tasks (user_id);
CREATE INDEX ix_tasks_user_completed ON tasks (user_id, completed);

CREATE TABLE focus_sessions (
    id INTEGER NOT NULL PRIMARY KEY,
    user_id INTEGER NOT NULL,
    duration INTEGER NOT NULL,
    mode VARCHAR(16) NOT NULL,
    completed BOOLEAN NOT NULL,
    started_at DATETIME NOT NULL,
    finished_at DATETIME NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE CASCADE
);
CREATE INDEX ix_focus_sessions_user_id ON focus_sessions (user_id);
CREATE INDEX ix_focus_user_finished ON focus_sessions (user_id, finished_at);

CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL PRIMARY KEY);
INSERT INTO alembic_version VALUES ('0002_add_last_city');
INSERT INTO users (id, telegram_id, first_name, created_at)
VALUES (1, 101, 'Legacy', '2026-01-01 00:00:00');
"""


_LEGACY_NUTRITION_SQL = _CORE_LEGACY_SQL + """
CREATE TABLE meal_entries (
    id INTEGER NOT NULL PRIMARY KEY,
    user_id INTEGER NOT NULL,
    day VARCHAR(10) NOT NULL,
    meal_type VARCHAR(16) NOT NULL,
    name VARCHAR(160) NOT NULL,
    calories INTEGER NOT NULL,
    protein FLOAT NOT NULL,
    carbs FLOAT NOT NULL,
    fat FLOAT NOT NULL,
    ingredients TEXT NOT NULL,
    serving_grams INTEGER NOT NULL,
    created_at DATETIME NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE CASCADE
);
CREATE INDEX ix_meal_entries_day ON meal_entries (day);
CREATE INDEX ix_meal_entries_user_id ON meal_entries (user_id);
CREATE INDEX ix_meals_user_day ON meal_entries (user_id, day);

CREATE TABLE saved_recipes (
    id INTEGER NOT NULL PRIMARY KEY,
    user_id INTEGER NOT NULL,
    name VARCHAR(160) NOT NULL,
    meal_type VARCHAR(16) NOT NULL,
    ingredients JSON NOT NULL,
    created_at DATETIME NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE CASCADE
);
CREATE INDEX ix_saved_recipes_user_id ON saved_recipes (user_id);
CREATE INDEX ix_recipes_user_name ON saved_recipes (user_id, name);

INSERT INTO meal_entries
    (id, user_id, day, meal_type, name, calories, protein, carbs, fat,
     ingredients, serving_grams, created_at)
VALUES
    (1, 1, '2026-01-01', 'lunch', 'normal meal',
     500, 20, 50, 15, '', 250, '2026-01-01 00:00:00'),
    (2, 1, '2026-01-01', 'snack', 'zero calorie macros',
     0, 7, 8, 9, '', 100, '2026-01-01 00:00:00'),
    (3, 1, '2026-01-02', 'dinner', 'all zero',
     0, 0, 0, 0, '', 100, '2026-01-01 00:00:00');
"""


def test_fresh_database_reaches_the_new_head(tmp_path):
    database = tmp_path / "fresh.db"

    _upgrade(database)

    assert _version(database) == HEAD
    assert {
        "users", "notes", "tasks", "focus_sessions", "meal_entries",
        "saved_recipes", "community_foods",
    } <= _tables(database)
    assert {
        "calorie_target", "protein_target", "carbs_target", "fat_target",
    } <= _columns(database, "users")
    assert {
        "serving_grams", "base_serving_grams", "base_calories",
        "base_protein", "base_carbs", "base_fat",
    } <= _columns(database, "meal_entries")
    assert {
        "ix_meal_entries_day", "ix_meal_entries_user_id", "ix_meals_user_day",
        "ix_saved_recipes_user_id", "ix_recipes_user_name",
        "ix_community_foods_barcode", "ix_community_foods_barcode_prefix",
        "ix_community_foods_prefix", "ix_community_foods_submitted_by",
    } <= _indexes(database)


def test_legacy_nutrition_database_is_reconciled_without_losing_data(tmp_path):
    database = tmp_path / "legacy_nutrition.db"
    _execute_script(database, _LEGACY_NUTRITION_SQL)

    _upgrade(database)

    assert _version(database) == HEAD
    assert "community_foods" in _tables(database)
    assert {
        "calorie_target", "protein_target", "carbs_target", "fat_target",
    } <= _columns(database, "users")

    targets = _query(
        database,
        "SELECT calorie_target, protein_target, carbs_target, fat_target "
        "FROM users WHERE id = 1",
    )[0]
    assert targets == (2000, 120, 250, 70)

    rows = _query(
        database,
        "SELECT id, calories, protein, carbs, fat, serving_grams, "
        "base_serving_grams, base_calories, base_protein, base_carbs, base_fat "
        "FROM meal_entries ORDER BY id",
    )
    by_id = {row[0]: row for row in rows}

    # A normal meal: current values are preserved and become the base values.
    assert by_id[1] == (1, 500, 20, 50, 15, 250, 250, 500, 20, 50, 15)
    # The historical bug: zero calories but non-zero macros. Both the current
    # values and the newly reconstructed base values must survive.
    assert by_id[2] == (2, 0, 7, 8, 9, 100, 100, 0, 7, 8, 9)
    # A genuinely empty meal stays empty.
    assert by_id[3] == (3, 0, 0, 0, 0, 100, 100, 0, 0, 0, 0)


def test_pre_nutrition_database_gets_all_missing_tables(tmp_path):
    database = tmp_path / "pre_nutrition.db"
    _execute_script(database, _CORE_LEGACY_SQL)

    _upgrade(database)

    assert _version(database) == HEAD
    assert {"meal_entries", "saved_recipes", "community_foods"} <= _tables(database)
    assert _query(
        database,
        "SELECT telegram_id, first_name FROM users WHERE id = 1",
    )[0] == (101, "Legacy")
    assert _query(
        database,
        "SELECT calorie_target, protein_target, carbs_target, fat_target "
        "FROM users WHERE id = 1",
    )[0] == (2000, 120, 250, 70)
    assert _query(database, "SELECT COUNT(*) FROM meal_entries")[0][0] == 0


def test_partially_patched_database_rebuilds_incomplete_base_columns(tmp_path):
    database = tmp_path / "partial.db"
    _execute_script(database, """
CREATE TABLE users (
    id INTEGER NOT NULL PRIMARY KEY,
    telegram_id BIGINT NOT NULL,
    username VARCHAR(64),
    first_name VARCHAR(128) NOT NULL,
    last_name VARCHAR(128),
    last_city VARCHAR(120),
    calorie_target INTEGER NOT NULL DEFAULT 2000,
    created_at DATETIME NOT NULL
);
CREATE UNIQUE INDEX ix_users_telegram_id ON users (telegram_id);

CREATE TABLE focus_sessions (
    id INTEGER NOT NULL PRIMARY KEY,
    user_id INTEGER NOT NULL,
    duration INTEGER NOT NULL,
    mode VARCHAR(16) NOT NULL,
    completed BOOLEAN NOT NULL,
    started_at DATETIME NOT NULL,
    finished_at DATETIME NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE CASCADE
);
CREATE INDEX ix_focus_sessions_user_id ON focus_sessions (user_id);
CREATE INDEX ix_focus_user_finished ON focus_sessions (user_id, finished_at);

CREATE TABLE meal_entries (
    id INTEGER NOT NULL PRIMARY KEY,
    user_id INTEGER NOT NULL,
    day VARCHAR(10) NOT NULL,
    meal_type VARCHAR(16) NOT NULL,
    name VARCHAR(160) NOT NULL,
    calories INTEGER NOT NULL,
    protein FLOAT NOT NULL,
    carbs FLOAT NOT NULL,
    fat FLOAT NOT NULL,
    ingredients TEXT NOT NULL,
    serving_grams INTEGER NOT NULL,
    base_serving_grams INTEGER NOT NULL DEFAULT 100,
    base_calories FLOAT NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL
);

CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL PRIMARY KEY);
INSERT INTO alembic_version VALUES ('0002_add_last_city');
INSERT INTO users (id, telegram_id, first_name, calorie_target, created_at)
VALUES (1, 101, 'Partial', 1800, '2026-01-01 00:00:00');
INSERT INTO meal_entries
    (id, user_id, day, meal_type, name, calories, protein, carbs, fat,
     ingredients, serving_grams, base_serving_grams, base_calories, created_at)
VALUES
    (1, 1, '2026-01-01', 'lunch', 'partial bases',
     400, 10, 20, 5, '', 200, 100, 0, '2026-01-01 00:00:00'),
    (2, 1, '2026-01-02', 'dinner', 'second partial base',
     600, 20, 40, 10, '', 200, 100, 0, '2026-01-01 00:00:00');
""")

    _upgrade(database)

    assert _version(database) == HEAD
    assert {
        "base_serving_grams", "base_calories", "base_protein",
        "base_carbs", "base_fat",
    } <= _columns(database, "meal_entries")
    assert _query(
        database,
        "SELECT calorie_target, protein_target, carbs_target, fat_target "
        "FROM users WHERE id = 1",
    )[0] == (1800, 120, 250, 70)

    rows = _query(
        database,
        "SELECT id, calories, protein, carbs, fat, serving_grams, "
        "base_serving_grams, base_calories, base_protein, base_carbs, base_fat "
        "FROM meal_entries ORDER BY id",
    )
    # The surviving base columns still hold their ADD COLUMN defaults, so the
    # tuple was never usable by the application. Both rows are rebuilt from
    # their authoritative current values.
    assert {row[0]: row for row in rows} == {
        1: (1, 400, 10, 20, 5, 200, 200, 400, 10, 20, 5),
        2: (2, 600, 20, 40, 10, 200, 200, 600, 20, 40, 10),
    }


def test_already_patched_current_schema_repairs_only_broken_backfill(tmp_path):
    database = tmp_path / "already_patched.db"
    _execute_script(database, """
CREATE TABLE users (
    id INTEGER NOT NULL PRIMARY KEY,
    telegram_id BIGINT NOT NULL,
    username VARCHAR(64),
    first_name VARCHAR(128) NOT NULL,
    last_name VARCHAR(128),
    last_city VARCHAR(120),
    calorie_target INTEGER NOT NULL DEFAULT 2000,
    protein_target INTEGER NOT NULL DEFAULT 120,
    carbs_target INTEGER NOT NULL DEFAULT 250,
    fat_target INTEGER NOT NULL DEFAULT 70,
    created_at DATETIME NOT NULL
);
CREATE UNIQUE INDEX ix_users_telegram_id ON users (telegram_id);

CREATE TABLE focus_sessions (
    id INTEGER NOT NULL PRIMARY KEY,
    user_id INTEGER NOT NULL,
    duration INTEGER NOT NULL,
    mode VARCHAR(16) NOT NULL,
    completed BOOLEAN NOT NULL,
    started_at DATETIME NOT NULL,
    finished_at DATETIME NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE CASCADE
);
CREATE INDEX ix_focus_sessions_user_id ON focus_sessions (user_id);
CREATE INDEX ix_focus_user_finished ON focus_sessions (user_id, finished_at);

CREATE TABLE meal_entries (
    id INTEGER NOT NULL PRIMARY KEY,
    user_id INTEGER NOT NULL,
    day VARCHAR(10) NOT NULL,
    meal_type VARCHAR(16) NOT NULL,
    name VARCHAR(160) NOT NULL,
    calories INTEGER NOT NULL,
    protein FLOAT NOT NULL,
    carbs FLOAT NOT NULL,
    fat FLOAT NOT NULL,
    ingredients TEXT NOT NULL,
    serving_grams INTEGER NOT NULL,
    base_serving_grams INTEGER NOT NULL DEFAULT 100,
    base_calories FLOAT NOT NULL DEFAULT 0,
    base_protein FLOAT NOT NULL DEFAULT 0,
    base_carbs FLOAT NOT NULL DEFAULT 0,
    base_fat FLOAT NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE CASCADE
);
CREATE INDEX ix_meal_entries_day ON meal_entries (day);
CREATE INDEX ix_meal_entries_user_id ON meal_entries (user_id);
CREATE INDEX ix_meals_user_day ON meal_entries (user_id, day);

CREATE TABLE community_foods (
    id INTEGER NOT NULL PRIMARY KEY,
    barcode VARCHAR(14) NOT NULL,
    barcode_prefix VARCHAR(7),
    name VARCHAR(200) NOT NULL,
    brand VARCHAR(120) NOT NULL,
    kcal FLOAT NOT NULL,
    protein FLOAT NOT NULL,
    carbs FLOAT NOT NULL,
    fat FLOAT NOT NULL,
    source VARCHAR(32) NOT NULL,
    submitted_by INTEGER NOT NULL,
    created_at DATETIME NOT NULL,
    FOREIGN KEY(submitted_by) REFERENCES users (id) ON DELETE CASCADE
);
INSERT INTO community_foods
    (id, barcode, barcode_prefix, name, brand, kcal, protein, carbs, fat,
     source, submitted_by, created_at)
VALUES (1, '12345678', NULL, 'Existing shared food', '', 100, 1, 2, 3,
        'community', 1, '2026-01-01 00:00:00');

CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL PRIMARY KEY);
INSERT INTO alembic_version VALUES ('0002_add_last_city');
INSERT INTO users (id, telegram_id, first_name, created_at)
VALUES (1, 101, 'Patched', '2026-01-01 00:00:00');
INSERT INTO meal_entries
    (id, user_id, day, meal_type, name, calories, protein, carbs, fat,
     ingredients, serving_grams, base_serving_grams, base_calories,
     base_protein, base_carbs, base_fat, created_at)
VALUES
    (1, 1, '2026-01-01', 'snack', 'broken backfill',
     0, 7, 8, 9, '', 100, 100, 0, 0, 0, 0, '2026-01-01 00:00:00'),
    (2, 1, '2026-01-02', 'lunch', 'valid resized',
     1000, 40, 80, 20, '', 500, 250, 500, 20, 50, 15,
     '2026-01-01 00:00:00');
""")

    _upgrade(database)

    assert _version(database) == HEAD
    rows = _query(
        database,
        "SELECT id, calories, protein, carbs, fat, serving_grams, "
        "base_serving_grams, base_calories, base_protein, base_carbs, base_fat "
        "FROM meal_entries ORDER BY id",
    )
    by_id = {row[0]: row for row in rows}
    assert by_id[1] == (1, 0, 7, 8, 9, 100, 100, 0, 7, 8, 9)
    # A valid base tuple and its resized current values must not be touched.
    assert by_id[2] == (2, 1000, 40, 80, 20, 500, 250, 500, 20, 50, 15)

    # Existing shared-catalog data is preserved and missing indexes are added.
    assert _query(
        database, "SELECT name, kcal FROM community_foods WHERE id = 1",
    )[0] == ("Existing shared food", 100)
    assert {
        "ix_community_foods_barcode", "ix_community_foods_barcode_prefix",
        "ix_community_foods_prefix", "ix_community_foods_submitted_by",
    } <= _indexes(database)


def test_repeated_migration_is_safe_and_keeps_resized_meals(tmp_path):
    database = tmp_path / "repeat.db"
    _upgrade(database)

    # Seed a user and a meal that has already been resized: current values are
    # twice the base values. Re-running 0003 must not reset either side.
    _execute_script(database, """
INSERT INTO users (telegram_id, first_name, created_at)
VALUES (101, 'Repeat', '2026-01-01 00:00:00');
INSERT INTO meal_entries
    (user_id, day, meal_type, name, calories, protein, carbs, fat, ingredients,
     serving_grams, base_serving_grams, base_calories, base_protein,
     base_carbs, base_fat, created_at)
VALUES
    (1, '2026-01-01', 'lunch', 'resized', 1000, 40, 80, 20, '',
     500, 250, 500, 20, 50, 15, '2026-01-01 00:00:00');
""")

    # A plain second upgrade is a no-op.
    _upgrade(database)

    # Simulate a database that is stamped 0002 even though the schema was
    # already reconciled, then run 0003 again.
    _assert_ok(_run_alembic(_sqlite_url(database), "stamp", LEGACY_REVISION))
    _upgrade(database)

    assert _version(database) == HEAD
    assert _query(
        database,
        "SELECT calories, protein, carbs, fat, serving_grams, "
        "base_serving_grams, base_calories, base_protein, base_carbs, base_fat "
        "FROM meal_entries WHERE id = 1",
    )[0] == (1000, 40, 80, 20, 500, 250, 500, 20, 50, 15)


def test_downgrade_is_refused_and_does_not_drop_tables(tmp_path):
    database = tmp_path / "downgrade.db"
    _upgrade(database)

    result = _run_alembic(_sqlite_url(database), "downgrade", "-1")

    assert result.returncode != 0
    assert "forward-only" in (result.stdout + result.stderr)
    assert _version(database) == HEAD
    assert {"users", "meal_entries", "saved_recipes", "community_foods"} <= _tables(database)


def test_importing_the_app_does_not_create_or_patch_schema(tmp_path):
    database = tmp_path / "empty.db"
    sqlite3.connect(database).close()
    env = os.environ.copy()
    env["DATABASE_URL"] = _sqlite_url(database)
    env["BOT_TOKEN"] = "test-token"

    result = subprocess.run(
        [sys.executable, "-c", "import app.main"],
        cwd=BACKEND_DIR,
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
    )

    assert result.returncode == 0, result.stderr
    assert _tables(database) == set()


# ---------------------------------------------------------------------------
# Stage 3.2 - preflight hardening (R1/R2/R3) and independent parity (R6)
# ---------------------------------------------------------------------------


def _schema_state(path):
    """Tables, columns and indexes, used to prove that a refusal did nothing."""
    state = {}
    for table in sorted(_tables(path)):
        state[table] = {
            "columns": tuple(sorted(_columns(path, table))),
            "indexes": tuple(sorted(
                row[1] for row in _query(path, f"PRAGMA index_list({table})")
            )),
        }
    return state


def _all_rows(path):
    return {
        table: _query(path, f"SELECT * FROM {table} ORDER BY 1")
        for table in sorted(_tables(path))
        if table != "alembic_version"
    }


def _upgrade_expecting_refusal(database, *fragments):
    """Run ``upgrade head`` and prove the refusal changed nothing at all."""
    before_schema = _schema_state(database)
    before_rows = _all_rows(database)

    result = _run_alembic(_sqlite_url(database), "upgrade", "head")

    assert result.returncode != 0, f"migration unexpectedly succeeded:\n{result.stdout}"
    output = result.stdout + result.stderr
    for fragment in fragments:
        assert fragment in output, f"{fragment!r} not found in:\n{output}"
    assert _version(database) == LEGACY_REVISION
    assert _schema_state(database) == before_schema
    assert _all_rows(database) == before_rows
    return result


def test_interrupted_startup_ddl_prefix_is_reconstructed(tmp_path):
    database = tmp_path / "interrupted_ddl.db"
    _execute_script(database, _LEGACY_NUTRITION_SQL)
    # The old startup loop crashed right after its first ALTER TABLE.
    _execute_script(database, """
ALTER TABLE meal_entries
    ADD COLUMN base_serving_grams INTEGER NOT NULL DEFAULT 100;
""")

    _upgrade(database)

    assert _version(database) == HEAD
    rows = _query(
        database,
        "SELECT id, calories, protein, carbs, fat, serving_grams, "
        "base_serving_grams, base_calories, base_protein, base_carbs, base_fat "
        "FROM meal_entries ORDER BY id",
    )
    assert {row[0]: row for row in rows} == {
        1: (1, 500, 20, 50, 15, 250, 250, 500, 20, 50, 15),
        2: (2, 0, 7, 8, 9, 100, 100, 0, 7, 8, 9),
        3: (3, 0, 0, 0, 0, 100, 100, 0, 0, 0, 0),
    }


def test_missing_base_serving_grams_with_nonzero_macros_is_refused(tmp_path):
    database = tmp_path / "suspicious_partial.db"
    _execute_script(database, _LEGACY_NUTRITION_SQL)
    # base_serving_grams is missing while the macro bases already hold real
    # values: this cannot come from the historical add-column order.
    _execute_script(database, """
ALTER TABLE meal_entries ADD COLUMN base_calories FLOAT NOT NULL DEFAULT 0;
ALTER TABLE meal_entries ADD COLUMN base_protein FLOAT NOT NULL DEFAULT 0;
ALTER TABLE meal_entries ADD COLUMN base_carbs FLOAT NOT NULL DEFAULT 0;
ALTER TABLE meal_entries ADD COLUMN base_fat FLOAT NOT NULL DEFAULT 0;
UPDATE meal_entries
SET base_calories = 500, base_protein = 20, base_carbs = 50, base_fat = 15
WHERE id = 1;
""")

    _upgrade_expecting_refusal(
        database, "base_serving_grams", "base_calories", "500", "refuses")


def test_partial_base_columns_with_suspicious_nulls_are_refused(tmp_path):
    database = tmp_path / "null_partial.db"
    _execute_script(database, _LEGACY_NUTRITION_SQL)
    # A nullable column without the ADD COLUMN default cannot come from the
    # historical startup DDL.
    _execute_script(database, """
ALTER TABLE meal_entries ADD COLUMN base_serving_grams INTEGER;
UPDATE meal_entries SET base_serving_grams = NULL;
""")

    _upgrade_expecting_refusal(database, "base_serving_grams", "nullable")


def test_partial_base_columns_outside_historical_order_are_refused(tmp_path):
    database = tmp_path / "non_prefix.db"
    _execute_script(database, _LEGACY_NUTRITION_SQL)
    # base_calories alone is not a prefix of the historical add order.
    _execute_script(database, """
ALTER TABLE meal_entries ADD COLUMN base_calories FLOAT NOT NULL DEFAULT 0;
""")

    _upgrade_expecting_refusal(
        database, "base_calories", "base_serving_grams", "not a prefix")


def test_complete_base_columns_are_not_overwritten(tmp_path):
    database = tmp_path / "complete_bases.db"
    _upgrade(database)
    _execute_script(database, """
INSERT INTO users (telegram_id, first_name, created_at)
VALUES (101, 'Complete', '2026-01-01 00:00:00');
INSERT INTO meal_entries
    (id, user_id, day, meal_type, name, calories, protein, carbs, fat,
     ingredients, serving_grams, base_serving_grams, base_calories,
     base_protein, base_carbs, base_fat, created_at)
VALUES
    (1, 1, '2026-01-01', 'lunch', 'valid resized',
     1000, 40, 80, 20, '', 500, 250, 500, 20, 50, 15,
     '2026-01-01 00:00:00'),
    (2, 1, '2026-01-02', 'snack', 'zero calorie valid bases',
     0, 7, 8, 9, '', 100, 100, 0, 7, 8, 9, '2026-01-01 00:00:00');
""")

    # Re-run 0003 by stamping back to the legacy revision.
    _assert_ok(_run_alembic(_sqlite_url(database), "stamp", LEGACY_REVISION))
    _upgrade(database)

    rows = _query(
        database,
        "SELECT id, calories, protein, carbs, fat, serving_grams, "
        "base_serving_grams, base_calories, base_protein, base_carbs, base_fat "
        "FROM meal_entries ORDER BY id",
    )
    assert {row[0]: row for row in rows} == {
        1: (1, 1000, 40, 80, 20, 500, 250, 500, 20, 50, 15),
        2: (2, 0, 7, 8, 9, 100, 100, 0, 7, 8, 9),
    }


_USERS_LEGACY_DECLARATIONS = (
    ("id", "INTEGER NOT NULL PRIMARY KEY", "1"),
    ("telegram_id", "BIGINT NOT NULL", "101"),
    ("username", "VARCHAR(64)", None),
    ("first_name", "VARCHAR(128) NOT NULL", "'Legacy'"),
    ("last_name", "VARCHAR(128)", None),
    ("last_city", "VARCHAR(120)", None),
    ("created_at", "DATETIME NOT NULL", "'2026-01-01 00:00:00'"),
)


def _users_schema_script(missing):
    kept = [
        (name, declaration, value)
        for name, declaration, value in _USERS_LEGACY_DECLARATIONS
        if name not in missing
    ]
    definitions = ", ".join(f"{name} {declaration}"
                            for name, declaration, _ in kept)
    names = ", ".join(name for name, _, value in kept if value is not None)
    values = ", ".join(value for _, _, value in kept if value is not None)
    return f"""
CREATE TABLE users ({definitions});
INSERT INTO users ({names}) VALUES ({values});
CREATE TABLE sentinel (id INTEGER NOT NULL PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO sentinel (id, value) VALUES (1, 'keep-me');
CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL PRIMARY KEY);
INSERT INTO alembic_version VALUES ('0002_add_last_city');
"""


@pytest.mark.parametrize(
    "missing",
    [
        ("telegram_id",),
        ("created_at",),
        ("last_city",),
        ("telegram_id", "created_at"),
    ],
)
def test_missing_users_legacy_columns_are_refused(tmp_path, missing):
    database = tmp_path / "users_missing.db"
    _execute_script(database, _users_schema_script(set(missing)))

    result = _upgrade_expecting_refusal(database, *missing)

    assert "Cannot reconcile the users table" in (result.stdout + result.stderr)


def test_index_name_collision_on_another_table_is_refused(tmp_path):
    database = tmp_path / "index_collision.db"
    _execute_script(database, _LEGACY_NUTRITION_SQL)
    _execute_script(database, """
CREATE INDEX ix_community_foods_barcode ON notes (user_id);
""")

    _upgrade_expecting_refusal(
        database, "ix_community_foods_barcode", "notes")


def test_existing_index_with_wrong_structure_is_refused(tmp_path):
    database = tmp_path / "index_structure.db"
    _execute_script(database, _LEGACY_NUTRITION_SQL)
    _execute_script(database, """
DROP INDEX ix_meal_entries_day;
CREATE INDEX ix_meal_entries_day ON meal_entries (meal_type);
""")

    _upgrade_expecting_refusal(
        database, "ix_meal_entries_day", "meal_type", "day")


def test_existing_index_with_wrong_uniqueness_is_refused(tmp_path):
    database = tmp_path / "index_unique.db"
    _upgrade(database)
    _execute_script(database, """
DROP INDEX ix_community_foods_barcode;
CREATE INDEX ix_community_foods_barcode ON community_foods (barcode);
""")
    _assert_ok(_run_alembic(_sqlite_url(database), "stamp", LEGACY_REVISION))

    _upgrade_expecting_refusal(
        database, "ix_community_foods_barcode", "unique=False")


def test_unknown_indexes_are_not_dropped(tmp_path):
    database = tmp_path / "unknown_index.db"
    _execute_script(database, _LEGACY_NUTRITION_SQL)
    _execute_script(database, """
CREATE INDEX custom_owner_index ON notes (user_id);
""")

    _upgrade(database)

    assert _version(database) == HEAD
    assert "custom_owner_index" in _indexes(database)


# A frozen, hand-written description of the schema that `alembic upgrade head`
# must produce on an empty SQLite database. It is intentionally independent of
# `Base.metadata` and of the SQLAlchemy models: if a migration and the models
# drift apart, this test fails instead of silently accepting either side.
_EXPECTED_SCHEMA = {
    "mobile_auth_challenges": {
        "columns": {
            "id": ("INTEGER", False, None),
            "challenge_id": ("VARCHAR(64)", False, None),
            "nonce_hash": ("VARCHAR(64)", False, None),
            "code_challenge": ("VARCHAR(128)", False, None),
            # Fresh installs create these tables in 0001 with ORM-side defaults.
            # The SQL defaults in 0019 apply only when upgrading older databases.
            "device_name": ("VARCHAR(120)", False, None),
            "status": ("VARCHAR(16)", False, None),
            "user_id": ("INTEGER", True, None),
            "created_at": ("DATETIME", False, None),
            "expires_at": ("DATETIME", False, None),
            "approved_at": ("DATETIME", True, None),
            "consumed_at": ("DATETIME", True, None),
        },
        "indexes": {
            "ix_mobile_auth_challenges_challenge_id": (("challenge_id",), True),
            "ix_mobile_auth_challenges_nonce_hash": (("nonce_hash",), True),
            "ix_mobile_auth_challenges_user_id": (("user_id",), False),
        },
    },
    "user_sessions": {
        "columns": {
            "id": ("INTEGER", False, None),
            "user_id": ("INTEGER", False, None),
            "device_name": ("VARCHAR(120)", False, None),
            "access_token_hash": ("VARCHAR(64)", False, None),
            "refresh_token_hash": ("VARCHAR(64)", False, None),
            "previous_refresh_token_hash": ("VARCHAR(64)", True, None),
            "access_expires_at": ("DATETIME", False, None),
            "refresh_expires_at": ("DATETIME", False, None),
            "revoked_at": ("DATETIME", True, None),
            "created_at": ("DATETIME", False, None),
            "last_used_at": ("DATETIME", False, None),
        },
        "indexes": {
            "ix_user_sessions_user_id": (("user_id",), False),
            "ix_user_sessions_access_token_hash": (("access_token_hash",), True),
            "ix_user_sessions_refresh_token_hash": (("refresh_token_hash",), True),
            "ix_user_sessions_previous_refresh_token_hash": (("previous_refresh_token_hash",), False),
        },
    },
    "users": {
        "columns": {
            "id": ("INTEGER", False, None),
            "telegram_id": ("BIGINT", False, None),
            "username": ("VARCHAR(64)", True, None),
            "first_name": ("VARCHAR(128)", False, None),
            "last_name": ("VARCHAR(128)", True, None),
            "last_city": ("VARCHAR(120)", True, None),
            "calorie_target": ("INTEGER", False, "2000"),
            "protein_target": ("INTEGER", False, "120"),
            "carbs_target": ("INTEGER", False, "250"),
            "fat_target": ("INTEGER", False, "70"),
            "water_target_ml": ("INTEGER", False, "2200"),
            "evening_reminder_hour": ("INTEGER", True, None),
            "reminder_tz_offset_min": ("INTEGER", False, "120"),
            "last_reminder_day": ("VARCHAR(10)", True, None),
            "pro_until": ("DATETIME", True, None),
            "created_at": ("DATETIME", False, None),
        },
        "indexes": {
            "ix_users_telegram_id": (("telegram_id",), True),
        },
    },
    "notes": {
        "columns": {
            "id": ("INTEGER", False, None),
            "user_id": ("INTEGER", False, None),
            "title": ("VARCHAR(200)", False, None),
            "content": ("TEXT", False, None),
            "created_at": ("DATETIME", False, None),
            "updated_at": ("DATETIME", False, None),
        },
        "indexes": {
            "ix_notes_user_id": (("user_id",), False),
            "ix_notes_user_updated": (("user_id", "updated_at"), False),
        },
    },
    "tasks": {
        "columns": {
            "id": ("INTEGER", False, None),
            "user_id": ("INTEGER", False, None),
            "title": ("VARCHAR(200)", False, None),
            "description": ("TEXT", False, None),
            "completed": ("BOOLEAN", False, None),
            "priority": ("VARCHAR(10)", False, None),
            "due_date": ("DATETIME", True, None),
            "scheduled_date": ("VARCHAR(10)", True, None),
            "scheduled_time": ("VARCHAR(5)", True, None),
            "tags": ("JSON", True, None),
            "created_at": ("DATETIME", False, None),
            "updated_at": ("DATETIME", False, None),
        },
        "indexes": {
            "ix_tasks_user_id": (("user_id",), False),
            "ix_tasks_user_completed": (("user_id", "completed"), False),
            "ix_tasks_scheduled_date": (("scheduled_date",), False),
        },
    },
    "food_favorites": {
        "columns": {
            "id": ("INTEGER", False, None),
            "user_id": ("INTEGER", False, None),
            "food_key": ("VARCHAR(64)", False, None),
            "snapshot": ("JSON", False, None),
        },
        "indexes": {"uq_favorite_user_key": (("user_id", "food_key"), True)},
    },
    "water_logs": {
        "columns": {
            "id": ("INTEGER", False, None),
            "user_id": ("INTEGER", False, None),
            "day": ("VARCHAR(10)", False, None),
            "ml": ("INTEGER", False, "0"),
        },
        "indexes": {"uq_water_logs_user_day": (("user_id", "day"), True)},
    },
    "ai_usage_events": {
        "columns": {
            "id": ("INTEGER", False, None),
            "user_id": ("INTEGER", False, None),
            "kind": ("VARCHAR(24)", False, None),
            "created_at": ("DATETIME", False, None),
        },
        "indexes": {
            "ix_ai_usage_events_user_created": (("user_id", "created_at"), False),
            "ix_ai_usage_events_created": (("created_at",), False),
        },
    },
    "body_weights": {
        "columns": {
            "id": ("INTEGER", False, None),
            "user_id": ("INTEGER", False, None),
            "day": ("VARCHAR(10)", False, None),
            "grams": ("INTEGER", False, None),
        },
        "indexes": {"uq_body_weights_user_day": (("user_id", "day"), True)},
    },
    "daily_journals": {
        "columns": {
            "id": ("INTEGER", False, None),
            "user_id": ("INTEGER", False, None),
            "day": ("VARCHAR(10)", False, None),
            "content": ("TEXT", False, None),
            "created_at": ("DATETIME", False, None),
            "updated_at": ("DATETIME", False, None),
        },
        "indexes": {
            "ix_daily_journals_user_id": (("user_id",), False),
            "uq_daily_journals_user_day": (("user_id", "day"), True),
        },
    },
    "focus_sessions": {
        "columns": {
            "id": ("INTEGER", False, None),
            "user_id": ("INTEGER", False, None),
            "duration": ("INTEGER", False, None),
            "mode": ("VARCHAR(16)", False, None),
            "completed": ("BOOLEAN", False, None),
            "started_at": ("DATETIME", False, None),
            "finished_at": ("DATETIME", False, None),
            "client_id": ("VARCHAR(36)", True, None),
        },
        "indexes": {
            "ix_focus_sessions_user_id": (("user_id",), False),
            "ix_focus_user_finished": (("user_id", "finished_at"), False),
            "uq_focus_sessions_user_client": (("user_id", "client_id"), True),
        },
    },
    "meal_entries": {
        "columns": {
            "id": ("INTEGER", False, None),
            "user_id": ("INTEGER", False, None),
            "day": ("VARCHAR(10)", False, None),
            "meal_type": ("VARCHAR(16)", False, None),
            "name": ("VARCHAR(160)", False, None),
            "calories": ("INTEGER", False, None),
            "protein": ("DOUBLE", True, None),
            "carbs": ("DOUBLE", True, None),
            "fat": ("DOUBLE", True, None),
            "ingredients": ("TEXT", False, None),
            "serving_grams": ("INTEGER", False, "100"),
            "base_serving_grams": ("INTEGER", False, "100"),
            "base_calories": ("DOUBLE", False, "0"),
            "base_protein": ("DOUBLE", True, None),
            "base_carbs": ("DOUBLE", True, None),
            "base_fat": ("DOUBLE", True, None),
            "created_at": ("DATETIME", False, None),
        },
        "indexes": {
            "ix_meal_entries_day": (("day",), False),
            "ix_meal_entries_user_id": (("user_id",), False),
            "ix_meals_user_day": (("user_id", "day"), False),
        },
    },
    "saved_recipes": {
        "columns": {
            "id": ("INTEGER", False, None),
            "user_id": ("INTEGER", False, None),
            "name": ("VARCHAR(160)", False, None),
            "meal_type": ("VARCHAR(16)", False, None),
            "ingredients": ("JSON", False, None),
            "created_at": ("DATETIME", False, None),
        },
        "indexes": {
            "ix_saved_recipes_user_id": (("user_id",), False),
            "ix_recipes_user_name": (("user_id", "name"), False),
        },
    },
    "community_foods": {
        "columns": {
            "id": ("INTEGER", False, None),
            "barcode": ("VARCHAR(14)", False, None),
            "barcode_prefix": ("VARCHAR(7)", True, None),
            "name": ("VARCHAR(200)", False, None),
            "normalized_name": ("VARCHAR(200)", True, None),
            "brand": ("VARCHAR(120)", False, None),
            "kcal": ("DOUBLE", False, None),
            "protein": ("DOUBLE", False, None),
            "carbs": ("DOUBLE", False, None),
            "fat": ("DOUBLE", False, None),
            "source": ("VARCHAR(32)", False, None),
            "submitted_by": ("INTEGER", False, None),
            "created_at": ("DATETIME", False, None),
        },
        "indexes": {
            "ix_community_foods_barcode": (("barcode",), True),
            "ix_community_foods_barcode_prefix": (("barcode_prefix",), False),
            "ix_community_foods_normalized": (("normalized_name",), False),
            "ix_community_foods_normalized_prefix": (("normalized_name",), False),
            "ix_community_foods_prefix": (("barcode_prefix",), False),
            "ix_community_foods_submitted_by": (("submitted_by",), False),
        },
    },
    "catalog_foods": {
        "columns": {
            "id": ("INTEGER", False, None),
            "source": ("VARCHAR(32)", False, None),
            "source_id": ("VARCHAR(200)", True, None),
            "name": ("VARCHAR(200)", False, None),
            "name_original": ("VARCHAR(200)", True, None),
            "name_ru": ("VARCHAR(200)", True, None),
            "name_uk": ("VARCHAR(200)", True, None),
            "category": ("VARCHAR(80)", False, None),
            "type": ("VARCHAR(16)", False, None),
            "kcal": ("DOUBLE", False, None),
            "protein": ("DOUBLE", False, None),
            "carbs": ("DOUBLE", False, None),
            "fat": ("DOUBLE", False, None),
            "serving_size": ("DOUBLE", False, None),
            "serving_unit": ("VARCHAR(8)", False, None),
            "preparation_state": ("VARCHAR(16)", True, None),
            "approximate": ("BOOLEAN", False, None),
            "source_url": ("VARCHAR(500)", True, None),
            "is_active": ("BOOLEAN", False, None),
            "created_at": ("DATETIME", False, None),
            "updated_at": ("DATETIME", False, None),
        },
        "indexes": {
            "uq_catalog_foods_source_source_id": (("source", "source_id"), True),
            "ix_catalog_foods_type_name": (("type", "name"), False),
            "ix_catalog_foods_category": (("category",), False),
            "ix_catalog_foods_active": (("is_active",), False),
        },
    },
    "personal_foods": {
        "columns": {
            "id": ("INTEGER", False, None),
            "user_id": ("INTEGER", False, None),
            "barcode": ("VARCHAR(14)", True, None),
            "barcode_prefix": ("VARCHAR(7)", True, None),
            "name": ("VARCHAR(200)", False, None),
            "normalized_name": ("VARCHAR(200)", True, None),
            "brand": ("VARCHAR(120)", False, None),
            "kcal": ("DOUBLE", False, None),
            "protein": ("DOUBLE", True, None),
            "carbs": ("DOUBLE", True, None),
            "fat": ("DOUBLE", True, None),
            "serving_size": ("DOUBLE", False, None),
            "serving_unit": ("VARCHAR(8)", False, None),
            "created_at": ("DATETIME", False, None),
            "updated_at": ("DATETIME", False, None),
        },
        "indexes": {
            "ix_personal_foods_user_id": (("user_id",), False),
            "uq_personal_foods_user_barcode": (("user_id", "barcode"), True),
            "ix_personal_foods_user_name": (("user_id", "name"), False),
            "ix_personal_foods_normalized": (("normalized_name",), False),
        },
    },
}

GLOBAL_CATALOG_TABLES = {
    "food_sources", "food_translations", "food_aliases",
    "nutrient_profiles", "food_servings", "food_barcodes",
    "recipe_ingredients", "food_search_terms", "recipe_details",
}

WORKOUT_TABLES = {
    "exercises", "muscle_groups", "exercise_muscle_groups",
    "workout_programs", "program_weeks", "workout_templates",
    "template_exercises", "template_exercise_sets",
    "program_schedule_entries",
    "schedule_entry_exercises", "schedule_entry_sets",
    "workout_sessions", "workout_session_exercises", "workout_session_sets",
}


def _schema_snapshot(path):
    snapshot = {}
    for table in sorted(_tables(path)):
        if table in {"alembic_version", "sqlite_sequence"}:
            continue
        columns = {
            row[1]: (row[2], not bool(row[3]), row[4])
            for row in _query(path, f"PRAGMA table_info({table})")
        }
        indexes = {}
        for row in _query(path, f"PRAGMA index_list({table})"):
            name, unique = row[1], bool(row[2])
            if name.startswith("sqlite_autoindex"):
                continue
            indexes[name] = (
                tuple(info[2] for info in
                      _query(path, f"PRAGMA index_info({name})")),
                unique,
            )
        snapshot[table] = {"columns": columns, "indexes": indexes}
    return snapshot


def test_fresh_schema_matches_frozen_snapshot(tmp_path):
    database = tmp_path / "parity.db"

    _upgrade(database)

    actual = _schema_snapshot(database)
    actual = {name: value for name, value in actual.items()
              if name not in GLOBAL_CATALOG_TABLES | WORKOUT_TABLES}
    assert set(actual) == set(_EXPECTED_SCHEMA)
    for table, expected in _EXPECTED_SCHEMA.items():
        assert actual[table]["columns"] == expected["columns"], table
        assert actual[table]["indexes"] == expected["indexes"], table


def test_global_catalog_foundation_schema(tmp_path):
    database = tmp_path / "global-parity.db"

    _upgrade(database)

    assert GLOBAL_CATALOG_TABLES <= _tables(database)
    assert {
        "code", "name", "license", "storage_permission",
        "translation_permission", "redistribution_permission",
        "approval_status",
    } <= _columns(database, "food_sources")
    assert {
        "food_id", "language", "name", "translation_source",
        "translation_status", "review_status", "is_primary",
    } <= _columns(database, "food_translations")
    assert {
        "food_id", "reference_amount", "reference_unit", "kcal",
        "protein", "carbs", "fat", "fiber", "sugar", "sodium",
        "source_code", "source_record_id", "dataset_version", "is_primary",
    } <= _columns(database, "nutrient_profiles")
    assert {
        "food_id", "barcode", "packaging_variant", "source_code",
    } <= _columns(database, "food_barcodes")
    assert {
        "recipe_food_id", "ingredient_food_id", "ingredient_name",
        "amount", "unit", "grams", "position",
    } <= _columns(database, "recipe_ingredients")
    assert {
        "uq_food_translations_food_language",
        "uq_food_barcodes_barcode",
        "ix_nutrient_profiles_primary",
    } <= _indexes(database)


_SEARCH_LEGACY_SQL = """
INSERT INTO users (id, telegram_id, first_name, created_at)
VALUES (1, 501, 'Search', CURRENT_TIMESTAMP);
INSERT INTO community_foods
    (id, barcode, name, brand, kcal, protein, carbs, fat, source, submitted_by, created_at)
VALUES (1, '12345678', 'Café au lait', '', 50, 2, 6, 2, 'community', 1, CURRENT_TIMESTAMP);
INSERT INTO catalog_foods
    (id, source, source_id, name, name_original, name_ru, name_uk, category, type,
     kcal, protein, carbs, fat, serving_size, serving_unit, approximate, is_active,
     created_at, updated_at)
VALUES (1, 'usda', 'fdc:1', 'Potato', 'Potato', 'Картофель', 'Картопля', 'Овощи',
        'ingredient', 77, 2, 17, 0, 100, 'g', FALSE, TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
INSERT INTO food_translations
    (id, food_id, language, name, translation_source, translation_status,
     review_status, is_primary, created_at)
VALUES (1, 1, 'ru', 'Картофель', 'manual', 'verified', 'approved', TRUE, CURRENT_TIMESTAMP),
       (2, 1, 'uk', 'Картопля', 'manual', 'verified', 'approved', FALSE, CURRENT_TIMESTAMP);
INSERT INTO food_aliases (id, food_id, language, alias, alias_type, created_at)
VALUES (1, 1, 'ru', 'картошка', 'search', CURRENT_TIMESTAMP);
"""


def _assert_search_backfill(database):
    assert "food_search_terms" in _tables(database)
    assert "normalized_name" in _columns(database, "community_foods")
    assert _query(
        database, "SELECT normalized_name FROM community_foods WHERE id = 1"
    ) == [("cafe au lait",)]
    terms = {
        (row[0], row[1], row[2])
        for row in _query(
            database,
            "SELECT language, term_type, normalized FROM food_search_terms WHERE food_id = 1",
        )
    }
    assert ("und", "canonical", "potato") in terms
    assert ("ru", "translation", "картофель") in terms
    assert ("uk", "translation", "картопля") in terms
    assert ("ru", "alias", "картошка") in terms
    normalized = {row[2] for row in terms}
    assert "kartofel" in normalized
    assert "kartoshka" in normalized
    assert "kartoplia" in normalized and "kartoplya" in normalized
    indexes = _indexes(database)
    assert {
        "uq_food_search_terms",
        "ix_food_search_terms_normalized",
        "ix_food_search_terms_normalized_prefix",
        "ix_community_foods_normalized",
    } <= indexes


def test_alembic_sqlite_engine_enables_foreign_keys(tmp_path):
    from sqlalchemy import text

    from app.database import create_migration_engine

    database = tmp_path / "alembic-fk.db"
    engine = create_migration_engine(
        {"sqlalchemy.url": f"sqlite:///{database.as_posix()}"}
    )
    try:
        with engine.connect() as connection:
            assert connection.execute(text("PRAGMA foreign_keys")).scalar() == 1
    finally:
        engine.dispose()


def test_workout_foundation_schema_and_seed(tmp_path):
    database = tmp_path / "workout.db"
    _upgrade(database)

    assert _version(database) == HEAD
    assert WORKOUT_TABLES <= _tables(database)
    assert {
        "id", "user_id", "name", "description", "equipment", "movement_type",
        "is_system", "created_at", "updated_at",
    } <= _columns(database, "exercises")
    assert {
        "id", "user_id", "name", "description", "goal", "duration_weeks",
        "start_date", "status", "created_at", "updated_at",
    } <= _columns(database, "workout_programs")
    assert {
        "id", "program_id", "week_number", "name", "week_type", "notes",
    } <= _columns(database, "program_weeks")
    assert {
        "id", "schedule_entry_id", "source_exercise_id",
        "source_template_exercise_id",
        "exercise_name_snapshot", "sort_order", "notes", "rest_seconds",
        "created_at", "updated_at",
    } <= _columns(database, "schedule_entry_exercises")
    assert {
        "id", "schedule_entry_exercise_id", "set_number", "set_type",
        "target_reps_min", "target_reps_max", "target_weight", "target_rir",
        "target_rpe", "rest_seconds",
    } <= _columns(database, "schedule_entry_sets")
    assert {
        "id", "user_id", "program_id", "program_week_id", "template_id",
        "name", "status", "started_at", "finished_at", "duration_seconds",
        "notes", "client_id", "client_fingerprint", "created_at", "updated_at",
    } <= _columns(database, "workout_sessions")
    assert {
        "id", "session_id", "source_exercise_id", "exercise_name_snapshot",
        "sort_order", "notes", "status", "operation_key",
        "operation_fingerprint", "created_at", "updated_at",
    } <= _columns(database, "workout_session_exercises")
    assert {
        "id", "session_exercise_id", "set_number", "set_type",
        "target_reps_min", "target_reps_max", "target_weight", "target_rir",
        "target_rpe", "actual_reps", "actual_weight", "actual_rir",
        "actual_rpe", "completed", "completed_at", "rest_seconds", "notes",
        "operation_key", "operation_fingerprint",
    } <= _columns(database, "workout_session_sets")

    assert {
        "uq_workout_programs_active_user",
        "ix_exercises_user_name",
        "ix_exercises_system_name",
        "ix_template_exercises_template_order",
        "ix_schedule_entry_exercises_entry_order",
        "ix_schedule_entry_sets_schedule_entry_exercise_id",
        "uq_schedule_entry_exercises_source",
        "uq_workout_sessions_user_client",
        "uq_workout_sessions_active_user",
        "ix_workout_sessions_user_status",
        "uq_workout_session_exercises_operation",
        "uq_workout_session_sets_number",
        "uq_workout_session_sets_operation",
    } <= _indexes(database)

    groups = dict(_query(database, "SELECT key, sort_order FROM muscle_groups"))
    assert len(groups) == 16
    assert groups["chest"] == 10
    assert groups["abs"] == 160

    system_count = _query(
        database, "SELECT COUNT(*) FROM exercises WHERE is_system = 1"
    )[0][0]
    assert system_count >= 20
    bench_id = _query(
        database, "SELECT id FROM exercises WHERE name = 'Bench Press' AND is_system = 1"
    )[0][0]
    links = set(_query(
        database,
        "SELECT mg.key, link.role FROM exercise_muscle_groups link "
        "JOIN muscle_groups mg ON mg.id = link.muscle_group_id "
        "WHERE link.exercise_id = ?",
        (bench_id,),
    ))
    assert ("chest", "primary") in links
    assert ("triceps", "secondary") in links

    # The partial unique index allows one active program per user but still
    # allows drafts and other users' active programs.
    connection = sqlite3.connect(database)
    try:
        connection.execute(
            "INSERT INTO users (id, telegram_id, first_name, created_at) "
            "VALUES (901, 990001, 'One', CURRENT_TIMESTAMP)"
        )
        connection.execute(
            "INSERT INTO users (id, telegram_id, first_name, created_at) "
            "VALUES (902, 990002, 'Two', CURRENT_TIMESTAMP)"
        )
        insert = (
            "INSERT INTO workout_programs "
            "(user_id, name, duration_weeks, status, created_at, updated_at) "
            "VALUES (?, ?, 4, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
        )
        connection.execute(insert, (901, "Draft", "draft"))
        connection.execute(insert, (901, "Active", "active"))
        connection.commit()
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute(insert, (901, "Second active", "active"))
        connection.rollback()
        connection.execute(insert, (902, "Other user active", "active"))
        connection.commit()

        connection.execute(
            "INSERT INTO program_weeks (program_id, week_number, week_type) "
            "VALUES (1, 1, 'normal')"
        )
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute(
                "INSERT INTO program_weeks (program_id, week_number, week_type) "
                "VALUES (1, 1, 'normal')"
            )
        connection.rollback()
    finally:
        connection.close()


def test_workout_migration_reconciles_an_existing_database(tmp_path):
    database = tmp_path / "workout-legacy.db"
    _upgrade(database)
    _execute_script(
        database,
        """
        INSERT INTO users (id, telegram_id, first_name, created_at)
        VALUES (1, 910001, 'Legacy', CURRENT_TIMESTAMP);
        INSERT INTO notes (id, user_id, title, content, created_at, updated_at)
        VALUES (1, 1, 'Keep me', 'Existing note', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
        """,
    )
    drops = "\n".join(
        f"DROP TABLE {table};"
        for table in (
            "workout_session_sets", "workout_session_exercises",
            "workout_sessions",
            "schedule_entry_sets", "schedule_entry_exercises",
            "program_schedule_entries", "template_exercise_sets",
            "template_exercises", "workout_templates", "program_weeks",
            "workout_programs", "exercise_muscle_groups", "exercises",
            "muscle_groups",
        )
    )
    _execute_script(
        database,
        f"UPDATE alembic_version SET version_num = '0013_daily_planner';\n{drops}",
    )
    assert WORKOUT_TABLES.isdisjoint(_tables(database))

    _upgrade(database)

    assert _version(database) == HEAD
    assert WORKOUT_TABLES <= _tables(database)
    assert _query(database, "SELECT title, content FROM notes WHERE id = 1") == [
        ("Keep me", "Existing note")
    ]
    assert _query(database, "SELECT COUNT(*) FROM muscle_groups")[0][0] == 16

    # Re-running the migration must not duplicate seed rows.
    before = _query(database, "SELECT COUNT(*) FROM exercises WHERE is_system = 1")[0][0]
    _upgrade(database)
    assert _query(database, "SELECT COUNT(*) FROM exercises WHERE is_system = 1")[0][0] == before


def test_workout_snapshot_backfill_preserves_existing_plans(tmp_path):
    database = tmp_path / "workout-backfill.db"
    _assert_ok(
        _run_alembic(
            _sqlite_url(database), "upgrade", "0014_workout_foundation"
        )
    )
    _execute_script(
        database,
        """
        INSERT INTO users (id, telegram_id, first_name, created_at)
        VALUES (1000, 910100, 'Backfill', CURRENT_TIMESTAMP);
        INSERT INTO exercises (id, user_id, name, is_system, created_at, updated_at)
        VALUES (1000, NULL, 'Snapshot Bench', TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
        INSERT INTO workout_templates (id, user_id, name, created_at, updated_at)
        VALUES (1000, 1000, 'Push', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
        INSERT INTO template_exercises
            (id, template_id, exercise_id, sort_order, notes, rest_seconds,
             created_at, updated_at)
        VALUES (1000, 1000, 1000, 2, 'Pause', 120,
                CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
        INSERT INTO template_exercise_sets
            (id, template_exercise_id, set_number, set_type, target_reps_min,
             target_reps_max, target_weight, target_rir, target_rpe, rest_seconds)
        VALUES (1000, 1000, 1, 'warmup', 12, 15, NULL, NULL, NULL, 60),
               (1001, 1000, 2, 'working', 8, 10, 60, 2, NULL, 120);
        INSERT INTO workout_programs
            (id, user_id, name, duration_weeks, status, created_at, updated_at)
        VALUES (1000, 1000, 'Plan', 4, 'draft', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
        INSERT INTO program_weeks (id, program_id, week_number, week_type)
        VALUES (1000, 1000, 1, 'normal');
        INSERT INTO program_schedule_entries
            (id, program_week_id, day_of_week, template_id, title, sort_order)
        VALUES (1000, 1000, 1, 1000, 'Push', 0);
        """,
    )

    _upgrade(database)

    exercises = _query(
        database,
        "SELECT exercise_name_snapshot, sort_order, notes, rest_seconds "
        "FROM schedule_entry_exercises WHERE schedule_entry_id = 1000",
    )
    assert exercises == [("Snapshot Bench", 2, "Pause", 120)]
    sets = _query(
        database,
        "SELECT set_number, set_type, target_reps_min, target_reps_max, "
        "target_weight, target_rir, rest_seconds "
        "FROM schedule_entry_sets ORDER BY set_number",
    )
    assert sets == [
        (1, "warmup", 12, 15, None, None, 60),
        (2, "working", 8, 10, 60, 2, 120),
    ]
    # The original template and set rows are untouched.
    assert _query(
        database, "SELECT COUNT(*) FROM template_exercise_sets"
    )[0][0] >= 2


def _prepare_0015(database):
    result = _run_alembic(
        _sqlite_url(database), "upgrade", "0015_workout_weekly_snapshots"
    )
    _assert_ok(result)


def _set_revision(database, revision):
    _execute_script(
        database,
        f"UPDATE alembic_version SET version_num = '{revision}';",
    )


def _rebuild_table_with(database, table, old, new):
    sql = _query(
        database,
        "SELECT sql FROM sqlite_master WHERE type='table' AND name=?",
        (table,),
    )[0][0]
    assert old in sql, (table, old, sql)
    _execute_script(
        database,
        f"DROP TABLE {table};\n{sql.replace(old, new)};",
    )


def _workout_snapshot_fixture(database, *, duplicate_source=False, high=2000):
    now = "CURRENT_TIMESTAMP"
    duplicates = ""
    if duplicate_source:
        duplicates = f"""
        INSERT INTO template_exercises
            (id, template_id, exercise_id, sort_order, rest_seconds,
             created_at, updated_at)
        VALUES ({high + 11}, {high}, {high}, 0, 90, {now}, {now});
        INSERT INTO template_exercise_sets
            (template_exercise_id, set_number, set_type, target_reps_min,
             target_reps_max, target_weight)
        VALUES ({high + 11}, 1, 'working', 8, 10, 45);
        """
    _execute_script(
        database,
        f"""
        INSERT INTO users (id, telegram_id, first_name, created_at)
        VALUES ({high}, {high + 100000}, 'Snapshot', {now});
        INSERT INTO exercises (id, user_id, name, is_system, created_at, updated_at)
        VALUES ({high}, NULL, 'Snapshot Bench', TRUE, {now}, {now}),
               ({high + 1}, NULL, 'Snapshot Squat', TRUE, {now}, {now});
        INSERT INTO workout_templates
            (id, user_id, name, created_at, updated_at)
        VALUES ({high}, {high}, 'Plan', {now}, {now});
        INSERT INTO template_exercises
            (id, template_id, exercise_id, sort_order, notes, rest_seconds,
             created_at, updated_at)
        VALUES ({high}, {high}, {high}, 0, 'Pause', 90, {now}, {now}),
               ({high + 1}, {high}, {high + 1}, 1, NULL, 120, {now}, {now});
        {duplicates}
        INSERT INTO template_exercise_sets
            (template_exercise_id, set_number, set_type, target_reps_min,
             target_reps_max, target_weight)
        VALUES ({high}, 1, 'working', 8, 10, 60),
               ({high}, 2, 'working', 8, 10, 55),
               ({high + 1}, 1, 'working', 5, 5, 100);
        INSERT INTO workout_programs
            (id, user_id, name, duration_weeks, status, created_at, updated_at)
        VALUES ({high}, {high}, 'Program', 4, 'draft', {now}, {now});
        INSERT INTO program_weeks (id, program_id, week_number, week_type)
        VALUES ({high}, {high}, 1, 'normal');
        INSERT INTO program_schedule_entries
            (id, program_week_id, day_of_week, template_id, sort_order)
        VALUES ({high}, {high}, 1, {high}, 0);
        """,
    )
    return high


def test_workout_snapshot_backfill_retry_restores_missing_rows(tmp_path):
    database = tmp_path / "workout-retry.db"
    _prepare_0015(database)
    high = _workout_snapshot_fixture(database)
    _upgrade(database)

    snapshot_exercises = _query(
        database,
        "SELECT id, source_template_exercise_id, source_exercise_id "
        "FROM schedule_entry_exercises WHERE schedule_entry_id = ? "
        "ORDER BY source_template_exercise_id",
        (high,),
    )
    assert len(snapshot_exercises) == 2
    assert [row[1] for row in snapshot_exercises] == [high, high + 1]
    first_id = snapshot_exercises[0][0]
    second_id = snapshot_exercises[1][0]
    first_set_one = _query(
        database,
        "SELECT id FROM schedule_entry_sets "
        "WHERE schedule_entry_exercise_id = ? AND set_number = 1",
        (first_id,),
    )[0][0]
    _execute_script(
        database,
        f"""
        UPDATE schedule_entry_sets SET target_weight = 77
        WHERE id = {first_set_one};
        DELETE FROM schedule_entry_exercises WHERE id = {second_id};
        DELETE FROM schedule_entry_sets
        WHERE schedule_entry_exercise_id = {first_id} AND set_number = 2;
        """,
    )
    _set_revision(database, "0015_workout_weekly_snapshots")
    _upgrade(database)

    restored = _query(
        database,
        "SELECT id, source_template_exercise_id FROM schedule_entry_exercises "
        "WHERE schedule_entry_id = ? ORDER BY source_template_exercise_id",
        (high,),
    )
    assert [row[1] for row in restored] == [high, high + 1]
    first_id = restored[0][0]
    assert _query(
        database,
        "SELECT set_number, target_weight FROM schedule_entry_sets "
        "WHERE schedule_entry_exercise_id = ? ORDER BY set_number",
        (first_id,),
    ) == [(1, 77), (2, 55)]
    assert _query(
        database,
        "SELECT COUNT(*) FROM schedule_entry_exercises WHERE schedule_entry_id = ?",
        (high,),
    )[0][0] == 2

    # A second reconciliation must not duplicate rows or overwrite the edit.
    _set_revision(database, "0015_workout_weekly_snapshots")
    _upgrade(database)
    assert _query(
        database,
        "SELECT COUNT(*) FROM schedule_entry_exercises WHERE schedule_entry_id = ?",
        (high,),
    )[0][0] == 2
    assert _query(
        database,
        "SELECT target_weight FROM schedule_entry_sets WHERE id = ?",
        (first_set_one,),
    )[0][0] == 77


def test_workout_snapshot_backfill_rejects_ambiguous_mapping(tmp_path):
    database = tmp_path / "workout-ambiguous.db"
    _assert_ok(
        _run_alembic(
            _sqlite_url(database), "upgrade", "0014_workout_foundation"
        )
    )
    high = 3000
    _workout_snapshot_fixture(database, high=high)
    _execute_script(
        database,
        f"""
        INSERT INTO template_exercises
            (id, template_id, exercise_id, sort_order, rest_seconds,
             created_at, updated_at)
        VALUES ({high + 2}, {high}, {high}, 0, 90,
                CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
        INSERT INTO template_exercise_sets
            (template_exercise_id, set_number, set_type, target_reps_min,
             target_reps_max, target_weight)
        VALUES ({high + 2}, 1, 'working', 8, 10, 50);
        """,
    )
    result = _run_alembic(_sqlite_url(database), "upgrade", "head")
    assert result.returncode != 0
    assert "ambiguous" in (result.stdout + result.stderr)
    assert _version(database) == "0015_workout_weekly_snapshots"


def test_workout_active_index_wrong_predicate_is_repaired_safely(tmp_path):
    database = tmp_path / "workout-active-index.db"
    _prepare_0015(database)
    _execute_script(
        database,
        """
        DROP INDEX uq_workout_programs_active_user;
        CREATE UNIQUE INDEX uq_workout_programs_active_user
            ON workout_programs (user_id) WHERE status = 'draft';
        INSERT INTO users (id, telegram_id, first_name, created_at)
        VALUES (4000, 400000, 'Index', CURRENT_TIMESTAMP);
        INSERT INTO workout_programs
            (user_id, name, duration_weeks, status, created_at, updated_at)
        VALUES (4000, 'Active', 4, 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
        """,
    )
    _upgrade(database)
    assert _version(database) == HEAD
    sql = _query(
        database,
        "SELECT sql FROM sqlite_master WHERE name='uq_workout_programs_active_user'",
    )[0][0]
    assert "status = 'active'" in sql
    connection = sqlite3.connect(database)
    try:
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute(
                "INSERT INTO workout_programs "
                "(user_id, name, duration_weeks, status, created_at, updated_at) "
                "VALUES (4000, 'Second', 4, 'active', CURRENT_TIMESTAMP, "
                "CURRENT_TIMESTAMP)"
            )
        connection.rollback()
    finally:
        connection.close()


def test_workout_active_index_repair_refuses_duplicate_active_programs(tmp_path):
    database = tmp_path / "workout-active-duplicates.db"
    _prepare_0015(database)
    _execute_script(
        database,
        """
        DROP INDEX uq_workout_programs_active_user;
        CREATE UNIQUE INDEX uq_workout_programs_active_user
            ON workout_programs (user_id) WHERE status = 'draft';
        INSERT INTO users (id, telegram_id, first_name, created_at)
        VALUES (4100, 410000, 'Index', CURRENT_TIMESTAMP);
        INSERT INTO workout_programs
            (user_id, name, duration_weeks, status, created_at, updated_at)
        VALUES (4100, 'A', 4, 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
               (4100, 'B', 4, 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
        """,
    )
    result = _run_alembic(_sqlite_url(database), "upgrade", "head")
    assert result.returncode != 0
    assert "duplicate active programs" in (result.stdout + result.stderr)
    assert _version(database) == "0015_workout_weekly_snapshots"


@pytest.mark.parametrize(
    ("table", "old", "new", "needle"),
    [
        (
            "template_exercise_sets",
            "target_weight DOUBLE",
            "target_weight TEXT",
            "target_weight",
        ),
        (
            "template_exercise_sets",
            "target_weight DOUBLE",
            "target_weight DOUBLE NOT NULL",
            "target_weight",
        ),
        (
            "program_weeks",
            "PRIMARY KEY (id)",
            "UNIQUE (id)",
            "primary key",
        ),
        (
            "template_exercise_sets",
            "target_weight IS NULL OR (target_weight >= 0 AND target_weight <= 1000)",
            "target_weight IS NULL OR target_weight >= 0",
            "check constraint",
        ),
        (
            "schedule_entry_exercises",
            "REFERENCES exercises (id) ON DELETE SET NULL",
            "REFERENCES exercises (id)",
            "ON DELETE",
        ),
    ],
)
def test_workout_structural_validation_rejects_incompatible_schema(
    tmp_path, table, old, new, needle
):
    database = tmp_path / f"workout-structure-{table}.db"
    _prepare_0015(database)
    _rebuild_table_with(database, table, old, new)
    _set_revision(database, "0015_workout_weekly_snapshots")
    result = _run_alembic(_sqlite_url(database), "upgrade", "head")
    assert result.returncode != 0
    assert needle.lower() in (result.stdout + result.stderr).lower()
    assert _version(database) == "0015_workout_weekly_snapshots"


def _prepare_0017(database):
    _assert_ok(
        _run_alembic(
            _sqlite_url(database), "upgrade", "0017_workout_sessions"
        )
    )


def _insert_session(database, user_id=5000, session_id=5000, status="in_progress"):
    _execute_script(
        database,
        f"""
        INSERT INTO users (id, telegram_id, first_name, created_at)
        VALUES ({user_id}, {user_id + 100000}, 'Session', CURRENT_TIMESTAMP);
        INSERT INTO workout_sessions
            (id, user_id, name, status, started_at, created_at, updated_at)
        VALUES ({session_id}, {user_id}, 'Session', '{status}',
                CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
        """,
    )


def test_session_integrity_rejects_duplicate_active_sessions(tmp_path):
    database = tmp_path / "session-duplicates.db"
    _prepare_0017(database)
    _execute_script(
        database,
        """
        DROP INDEX IF EXISTS uq_workout_sessions_active_user;
        INSERT INTO users (id, telegram_id, first_name, created_at)
        VALUES (5000, 510000, 'Session', CURRENT_TIMESTAMP);
        INSERT INTO workout_sessions
            (id, user_id, name, status, started_at, created_at, updated_at)
        VALUES (5000, 5000, 'First', 'in_progress',
                CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
               (5001, 5000, 'Second', 'in_progress',
                CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
        """,
    )
    result = _run_alembic(_sqlite_url(database), "upgrade", "head")
    assert result.returncode != 0
    assert "multiple in-progress sessions" in (result.stdout + result.stderr)
    assert _version(database) == "0017_workout_sessions"


def test_session_integrity_preserves_one_active_session_and_adds_keys(tmp_path):
    database = tmp_path / "session-active.db"
    _prepare_0017(database)
    _insert_session(database)
    _upgrade(database)

    assert _version(database) == HEAD
    assert "client_fingerprint" in _columns(database, "workout_sessions")
    assert "operation_key" in _columns(database, "workout_session_exercises")
    assert "operation_key" in _columns(database, "workout_session_sets")
    assert _query(database, "SELECT name FROM workout_sessions WHERE id=5000") == [
        ("Session",)
    ]
    connection = sqlite3.connect(database)
    try:
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute(
                "INSERT INTO workout_sessions "
                "(user_id, name, status, started_at, created_at, updated_at) "
                "VALUES (5000, 'Second', 'in_progress', CURRENT_TIMESTAMP, "
                "CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
            )
        connection.rollback()
    finally:
        connection.close()


@pytest.mark.parametrize(
    ("table", "old", "new", "needle"),
    [
        (
            "workout_sessions",
            "status VARCHAR(16) NOT NULL",
            "status TEXT NOT NULL",
            "status",
        ),
        (
            "workout_session_sets",
            "NOT completed OR actual_reps IS NOT NULL",
            "completed OR actual_reps IS NOT NULL",
            "check",
        ),
        (
            "workout_session_sets",
            "REFERENCES workout_session_exercises (id) ON DELETE CASCADE",
            "REFERENCES workout_session_exercises (id)",
            "ON DELETE",
        ),
    ],
)
def test_session_integrity_rejects_incompatible_0017_schema(
    tmp_path, table, old, new, needle
):
    database = tmp_path / f"session-incompatible-{table}.db"
    _prepare_0017(database)
    _rebuild_table_with(database, table, old, new)
    _set_revision(database, "0017_workout_sessions")
    result = _run_alembic(_sqlite_url(database), "upgrade", "head")
    assert result.returncode != 0
    assert needle.lower() in (result.stdout + result.stderr).lower()
    assert _version(database) == "0017_workout_sessions"


def test_workout_reconciliation_restores_missing_indexes(tmp_path):
    database = tmp_path / "workout-indexes.db"
    _upgrade(database)
    _execute_script(
        database,
        """
        DROP INDEX ix_exercises_user_name;
        DROP INDEX ix_template_exercises_template_order;
        DROP INDEX uq_workout_programs_active_user;
        DROP INDEX ix_schedule_entry_exercises_entry_order;
        UPDATE alembic_version SET version_num = '0013_daily_planner';
        """,
    )
    _upgrade(database)

    assert _version(database) == HEAD
    assert {
        "ix_exercises_user_name",
        "ix_template_exercises_template_order",
        "uq_workout_programs_active_user",
        "ix_schedule_entry_exercises_entry_order",
    } <= _indexes(database)

    # The repaired partial index still allows exactly one active program.
    connection = sqlite3.connect(database)
    try:
        connection.execute(
            "INSERT INTO users (id, telegram_id, first_name, created_at) "
            "VALUES (1100, 910110, 'Active', CURRENT_TIMESTAMP)"
        )
        insert = (
            "INSERT INTO workout_programs "
            "(user_id, name, duration_weeks, status, created_at, updated_at) "
            "VALUES (?, ?, 4, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
        )
        connection.execute(insert, (1100, "One", "active"))
        connection.commit()
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute(insert, (1100, "Two", "active"))
        connection.rollback()
    finally:
        connection.close()


def test_workout_reconciliation_rejects_wrong_index_structure(tmp_path):
    database = tmp_path / "workout-wrong-index.db"
    _upgrade(database)
    _execute_script(
        database,
        """
        DROP INDEX ix_exercises_user_name;
        CREATE INDEX ix_exercises_user_name ON exercises (name);
        UPDATE alembic_version SET version_num = '0014_workout_foundation';
        """,
    )
    result = _run_alembic(_sqlite_url(database), "upgrade", "head")
    assert result.returncode != 0
    assert "has" in (result.stdout + result.stderr)
    assert "expected" in (result.stdout + result.stderr)
    assert _version(database) == "0014_workout_foundation"


def test_workout_reconciliation_restores_missing_tables_and_repeats_safely(tmp_path):
    database = tmp_path / "workout-tables.db"
    _upgrade(database)
    _execute_script(
        database,
        """
        DROP TABLE schedule_entry_sets;
        DROP TABLE template_exercise_sets;
        UPDATE alembic_version SET version_num = '0014_workout_foundation';
        """,
    )
    _upgrade(database)

    assert _version(database) == HEAD
    assert {
        "schedule_entry_sets", "template_exercise_sets",
    } <= _tables(database)
    counts = {
        table: _query(database, f"SELECT COUNT(*) FROM {table}")[0][0]
        for table in ("exercises", "muscle_groups", "template_exercise_sets")
    }

    _upgrade(database)
    assert {
        table: _query(database, f"SELECT COUNT(*) FROM {table}")[0][0]
        for table in counts
    } == counts


def test_workout_reconciliation_repairs_partial_seed_rows(tmp_path):
    database = tmp_path / "workout-seeds.db"
    _upgrade(database)
    system_count = _query(
        database, "SELECT COUNT(*) FROM exercises WHERE is_system = 1"
    )[0][0]
    link_count = _query(
        database, "SELECT COUNT(*) FROM exercise_muscle_groups"
    )[0][0]
    _execute_script(
        database,
        """
        DELETE FROM exercise_muscle_groups
        WHERE muscle_group_id = (SELECT id FROM muscle_groups WHERE key = 'chest');
        DELETE FROM muscle_groups WHERE key = 'chest';
        DELETE FROM exercise_muscle_groups
        WHERE exercise_id = (SELECT id FROM exercises WHERE name = 'Plank' AND is_system = TRUE);
        DELETE FROM exercises WHERE name = 'Plank' AND is_system = TRUE;
        UPDATE alembic_version SET version_num = '0014_workout_foundation';
        """,
    )
    _upgrade(database)

    assert _query(database, "SELECT COUNT(*) FROM muscle_groups")[0][0] == 16
    assert _query(
        database, "SELECT COUNT(*) FROM exercises WHERE is_system = 1"
    )[0][0] == system_count
    assert _query(
        database,
        "SELECT COUNT(*) FROM exercise_muscle_groups link "
        "JOIN muscle_groups mg ON mg.id = link.muscle_group_id "
        "WHERE mg.key = 'chest'",
    )[0][0] > 0
    assert _query(
        database, "SELECT COUNT(*) FROM exercise_muscle_groups"
    )[0][0] == link_count

    _upgrade(database)
    assert _query(
        database, "SELECT COUNT(*) FROM exercises WHERE is_system = 1"
    )[0][0] == system_count


def test_workout_reconciliation_rejects_incompatible_snapshot_table(tmp_path):
    database = tmp_path / "workout-incompatible.db"
    _upgrade(database)
    _execute_script(
        database,
        """
        DROP TABLE schedule_entry_sets;
        CREATE TABLE schedule_entry_sets (id INTEGER PRIMARY KEY);
        UPDATE alembic_version SET version_num = '0014_workout_foundation';
        """,
    )
    result = _run_alembic(_sqlite_url(database), "upgrade", "head")
    assert result.returncode != 0
    assert "missing column" in (result.stdout + result.stderr)
    assert _version(database) == "0014_workout_foundation"


def test_multilingual_search_schema_and_backfill(tmp_path):
    database = tmp_path / "search.db"
    _assert_ok(_run_alembic(_sqlite_url(database), "upgrade", "0007_catalog_cleanup"))

    # Emulate a database created before 0008, then add legacy catalog rows.
    _execute_script(database, """
DROP TABLE food_search_terms;
DROP INDEX IF EXISTS ix_community_foods_normalized;
DROP INDEX IF EXISTS ix_community_foods_normalized_prefix;
ALTER TABLE community_foods DROP COLUMN normalized_name;
""" + _SEARCH_LEGACY_SQL)

    _assert_ok(_run_alembic(_sqlite_url(database), "upgrade", "head"))

    assert _version(database) == HEAD
    _assert_search_backfill(database)


def test_recipe_composition_schema(tmp_path):
    database = tmp_path / "recipe-schema.db"

    _upgrade(database)

    assert "recipe_details" in _tables(database)
    assert {
        "preparation_state", "edible_portion", "nutrient_snapshot",
    } <= _columns(database, "recipe_ingredients")
    assert {
        "food_id", "cooked_weight_grams", "uncooked_weight_grams",
        "portion_count", "quality", "calculation_method", "dataset_version",
    } <= _columns(database, "recipe_details")


def test_catalog_cleanup_drops_duplicate_indexes_and_clarifies_builtin(tmp_path):
    database = tmp_path / "cleanup-parity.db"

    _upgrade(database)

    indexes = _indexes(database)
    assert {
        "ix_food_barcodes_food_id",
        "ix_food_servings_food_id",
        "ix_nutrient_profiles_food_id",
    } <= indexes
    assert not {
        "ix_food_barcodes_food",
        "ix_food_servings_food",
        "ix_nutrient_profiles_food",
    } & indexes

    rows = _query(
        database,
        "SELECT license, limitations FROM food_sources WHERE code = 'builtin'",
    )
    assert len(rows) == 1
    license_text, limitations = rows[0]
    assert "CC0" in license_text
    assert "origin" in limitations.lower()


# ---------------------------------------------------------------------------
# Stage 4.4 - Focus idempotency key (0004_focus_session_client_id)
# ---------------------------------------------------------------------------


_LEGACY_FOCUS_SQL = _CORE_LEGACY_SQL + """
INSERT INTO focus_sessions
    (id, user_id, duration, mode, completed, started_at, finished_at)
VALUES
    (1, 1, 25, 'focus', 1, '2026-01-01 09:00:00', '2026-01-01 09:25:00'),
    (2, 1, 5, 'short_break', 1, '2026-01-01 10:00:00', '2026-01-01 10:05:00');
"""

_CLIENT_A = "11111111-1111-4111-8111-111111111111"
_CLIENT_B = "22222222-2222-4222-8222-222222222222"


def _seed_two_users(database):
    _execute_script(database, """
INSERT INTO users (id, telegram_id, first_name, created_at) VALUES
    (1, 201, 'One', '2026-01-01 00:00:00'),
    (2, 202, 'Two', '2026-01-01 00:00:00');
""")


def test_focus_legacy_sessions_survive_with_null_client_id(tmp_path):
    database = tmp_path / "focus_legacy.db"
    _execute_script(database, _LEGACY_FOCUS_SQL)

    _upgrade(database)

    assert _version(database) == HEAD
    assert "client_id" in _columns(database, "focus_sessions")
    assert _query(
        database,
        "SELECT id, duration, mode, client_id FROM focus_sessions ORDER BY id",
    ) == [
        (1, 25, "focus", None),
        (2, 5, "short_break", None),
    ]
    assert "uq_focus_sessions_user_client" in _indexes(database)


def test_focus_client_id_is_unique_per_user_only(tmp_path):
    database = tmp_path / "focus_unique.db"
    _upgrade(database)
    _seed_two_users(database)

    _execute_script(database, f"""
INSERT INTO focus_sessions
    (user_id, duration, mode, completed, started_at, finished_at, client_id)
VALUES
    (1, 25, 'focus', 1, '2026-01-01 09:00:00', '2026-01-01 09:25:00', '{_CLIENT_A}');
""")

    with pytest.raises(sqlite3.IntegrityError):
        _execute_script(database, f"""
INSERT INTO focus_sessions
    (user_id, duration, mode, completed, started_at, finished_at, client_id)
VALUES
    (1, 5, 'short_break', 1, '2026-01-01 10:00:00', '2026-01-01 10:05:00', '{_CLIENT_A}');
""")

    # Same UUID for another user, and any number of legacy NULL rows, are fine.
    _execute_script(database, f"""
INSERT INTO focus_sessions
    (user_id, duration, mode, completed, started_at, finished_at, client_id)
VALUES
    (2, 25, 'focus', 1, '2026-01-01 09:00:00', '2026-01-01 09:25:00', '{_CLIENT_A}'),
    (1, 25, 'focus', 1, '2026-01-02 09:00:00', '2026-01-02 09:25:00', NULL),
    (1, 25, 'focus', 1, '2026-01-03 09:00:00', '2026-01-03 09:25:00', NULL);
""")

    assert _query(
        database,
        "SELECT COUNT(*), COUNT(client_id) FROM focus_sessions",
    )[0] == (4, 2)


def test_focus_migration_can_be_reapplied(tmp_path):
    database = tmp_path / "focus_repeat.db"
    _upgrade(database)
    _seed_two_users(database)
    _execute_script(database, f"""
INSERT INTO focus_sessions
    (user_id, duration, mode, completed, started_at, finished_at, client_id)
VALUES
    (1, 25, 'focus', 1, '2026-01-01 09:00:00', '2026-01-01 09:25:00', '{_CLIENT_A}');
""")

    _assert_ok(_run_alembic(_sqlite_url(database), "stamp", LEGACY_REVISION))
    _upgrade(database)

    assert _version(database) == HEAD
    assert _query(
        database,
        "SELECT id, user_id, client_id FROM focus_sessions",
    ) == [(1, 1, _CLIENT_A)]
    assert "uq_focus_sessions_user_client" in _indexes(database)


def test_focus_downgrade_is_refused_and_keeps_data(tmp_path):
    database = tmp_path / "focus_downgrade.db"
    _upgrade(database)
    _seed_two_users(database)
    _execute_script(database, f"""
INSERT INTO focus_sessions
    (user_id, duration, mode, completed, started_at, finished_at, client_id)
VALUES
    (1, 25, 'focus', 1, '2026-01-01 09:00:00', '2026-01-01 09:25:00', '{_CLIENT_A}');
""")

    result = _run_alembic(_sqlite_url(database), "downgrade", "-1")

    assert result.returncode != 0
    assert "forward-only" in (result.stdout + result.stderr)
    assert _version(database) == HEAD
    assert _query(
        database,
        "SELECT user_id, client_id FROM focus_sessions",
    ) == [(1, _CLIENT_A)]
    assert "client_id" in _columns(database, "focus_sessions")
    assert "uq_focus_sessions_user_client" in _indexes(database)


def test_focus_wrong_index_structure_is_refused(tmp_path):
    database = tmp_path / "focus_bad_index.db"
    _upgrade(database)
    _seed_two_users(database)
    _execute_script(database, f"""
DROP INDEX uq_focus_sessions_user_client;
CREATE INDEX uq_focus_sessions_user_client
    ON focus_sessions (user_id, client_id);
INSERT INTO focus_sessions
    (user_id, duration, mode, completed, started_at, finished_at, client_id)
VALUES
    (1, 25, 'focus', 1, '2026-01-01 09:00:00', '2026-01-01 09:25:00', '{_CLIENT_A}');
""")
    _assert_ok(_run_alembic(_sqlite_url(database), "stamp", "0003_nutrition_schema"))

    before_schema = _schema_state(database)
    before_rows = _all_rows(database)
    result = _run_alembic(_sqlite_url(database), "upgrade", "head")

    assert result.returncode != 0
    output = result.stdout + result.stderr
    assert "uq_focus_sessions_user_client" in output
    assert "unique=False" in output
    assert _version(database) == "0003_nutrition_schema"
    assert _schema_state(database) == before_schema
    assert _all_rows(database) == before_rows


def test_focus_duplicate_client_ids_are_refused(tmp_path):
    database = tmp_path / "focus_duplicates.db"
    _upgrade(database)
    _seed_two_users(database)
    _execute_script(database, f"""
DROP INDEX uq_focus_sessions_user_client;
INSERT INTO focus_sessions
    (user_id, duration, mode, completed, started_at, finished_at, client_id)
VALUES
    (1, 25, 'focus', 1, '2026-01-01 09:00:00', '2026-01-01 09:25:00', '{_CLIENT_A}'),
    (1, 25, 'focus', 1, '2026-01-02 09:00:00', '2026-01-02 09:25:00', '{_CLIENT_A}');
""")
    _assert_ok(_run_alembic(_sqlite_url(database), "stamp", "0003_nutrition_schema"))

    before_rows = _all_rows(database)
    result = _run_alembic(_sqlite_url(database), "upgrade", "head")

    assert result.returncode != 0
    output = result.stdout + result.stderr
    assert "duplicate" in output.lower()
    assert _version(database) == "0003_nutrition_schema"
    assert "uq_focus_sessions_user_client" not in _indexes(database)
    assert _all_rows(database) == before_rows


# ---------------------------------------------------------------------------
# Stage 7.0.2a - SQLite NOT NULL -> nullable rebuilds (0011, 0012)
# ---------------------------------------------------------------------------


def _notnull_flags(path, table):
    return {row[1]: row[3] for row in _query(path, f"PRAGMA table_info({table})")}


def test_sqlite_0011_makes_legacy_personal_food_macros_nullable(tmp_path):
    database = tmp_path / "pf-nullable.db"
    _assert_ok(_run_alembic(_sqlite_url(database), "upgrade", "0010_personal_foods"))

    # Simulate the table exactly as 0010 creates it on a pre-PersonalFood
    # database: macros are NOT NULL, indexes already exist.
    _execute_script(database, """
DROP TABLE personal_foods;
CREATE TABLE personal_foods (
    id INTEGER NOT NULL PRIMARY KEY,
    user_id INTEGER NOT NULL,
    barcode VARCHAR(14),
    barcode_prefix VARCHAR(7),
    name VARCHAR(200) NOT NULL,
    normalized_name VARCHAR(200),
    brand VARCHAR(120) NOT NULL,
    kcal FLOAT NOT NULL,
    protein FLOAT NOT NULL,
    carbs FLOAT NOT NULL,
    fat FLOAT NOT NULL,
    serving_size FLOAT NOT NULL,
    serving_unit VARCHAR(8) NOT NULL,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE CASCADE
);
CREATE INDEX ix_personal_foods_user_id ON personal_foods (user_id);
CREATE UNIQUE INDEX uq_personal_foods_user_barcode ON personal_foods (user_id, barcode);
CREATE INDEX ix_personal_foods_user_name ON personal_foods (user_id, name);
CREATE INDEX ix_personal_foods_normalized ON personal_foods (normalized_name);
INSERT INTO users (id, telegram_id, first_name, created_at)
VALUES (1, 901, 'Legacy', '2026-01-01 00:00:00');
INSERT INTO personal_foods
    (id, user_id, barcode, name, brand, kcal, protein, carbs, fat,
     serving_size, serving_unit, created_at, updated_at)
VALUES (1, 1, '12345678', 'Legacy product', '', 250, 10, 20, 5, 100, 'g',
        '2026-01-01 00:00:00', '2026-01-01 00:00:00');
""")

    _assert_ok(_run_alembic(_sqlite_url(database), "upgrade", "head"))
    assert _version(database) == HEAD

    flags = _notnull_flags(database, "personal_foods")
    for name in ("protein", "carbs", "fat"):
        assert flags[name] == 0, name
    assert flags["kcal"] == 1 and flags["name"] == 1

    assert _query(
        database, "SELECT kcal, protein, carbs, fat FROM personal_foods WHERE id = 1"
    ) == [(250, 10, 20, 5)]
    assert {
        "ix_personal_foods_user_id", "uq_personal_foods_user_barcode",
        "ix_personal_foods_user_name", "ix_personal_foods_normalized",
    } <= _indexes(database)

    _execute_script(database, """
INSERT INTO personal_foods
    (user_id, barcode, name, brand, kcal, protein, carbs, fat,
     serving_size, serving_unit, created_at, updated_at)
VALUES (1, '87654321', 'Null macros', '', 120, NULL, NULL, NULL, 100, 'g',
        '2026-01-01 00:00:00', '2026-01-01 00:00:00');
""")
    assert _query(
        database, "SELECT protein, carbs, fat FROM personal_foods WHERE barcode = '87654321'"
    ) == [(None, None, None)]

def test_sqlite_0013_adds_planner_without_changing_existing_tasks(tmp_path):
    database = tmp_path / "daily-planner.db"
    _execute_script(database, _CORE_LEGACY_SQL + """
INSERT INTO tasks (id, user_id, title, description, completed, priority,
                   due_date, created_at, updated_at)
VALUES (1, 1, 'Legacy task', 'Keep me', 0, 'high', NULL,
        '2026-01-01 00:00:00', '2026-01-01 00:00:00');
""")

    _upgrade(database)

    assert _version(database) == HEAD
    row = _query(database, "SELECT title, description, completed, priority, "
                          "scheduled_date, scheduled_time, tags FROM tasks WHERE id=1")[0]
    assert row[:6] == ("Legacy task", "Keep me", 0, "high", None, None)
    assert row[6] is None
    assert "daily_journals" in _tables(database)



def test_sqlite_0012_makes_diary_macros_nullable_and_keeps_rows(tmp_path):
    database = tmp_path / "meal-nullable.db"
    _assert_ok(_run_alembic(_sqlite_url(database), "upgrade", "0011_personal_food_nulls"))

    # Simulate a legacy diary with NOT NULL macro snapshots.
    _execute_script(database, """
DROP TABLE meal_entries;
CREATE TABLE meal_entries (
    id INTEGER NOT NULL PRIMARY KEY,
    user_id INTEGER NOT NULL,
    day VARCHAR(10) NOT NULL,
    meal_type VARCHAR(16) NOT NULL,
    name VARCHAR(160) NOT NULL,
    calories INTEGER NOT NULL,
    protein FLOAT NOT NULL,
    carbs FLOAT NOT NULL,
    fat FLOAT NOT NULL,
    ingredients TEXT NOT NULL,
    serving_grams INTEGER NOT NULL DEFAULT 100,
    base_serving_grams INTEGER NOT NULL DEFAULT 100,
    base_calories FLOAT NOT NULL DEFAULT 0,
    base_protein FLOAT NOT NULL DEFAULT 0,
    base_carbs FLOAT NOT NULL DEFAULT 0,
    base_fat FLOAT NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE CASCADE
);
CREATE INDEX ix_meal_entries_day ON meal_entries (day);
CREATE INDEX ix_meal_entries_user_id ON meal_entries (user_id);
CREATE INDEX ix_meals_user_day ON meal_entries (user_id, day);
INSERT INTO users (id, telegram_id, first_name, created_at)
VALUES (1, 902, 'Legacy', '2026-01-01 00:00:00');
INSERT INTO meal_entries
    (id, user_id, day, meal_type, name, calories, protein, carbs, fat,
     ingredients, serving_grams, base_serving_grams, base_calories,
     base_protein, base_carbs, base_fat, created_at)
VALUES (1, 1, '2026-01-01', 'lunch', 'Existing meal', 400, 30, 40, 12, '',
        100, 100, 400, 30, 40, 12, '2026-01-01 00:00:00');
""")

    _assert_ok(_run_alembic(_sqlite_url(database), "upgrade", "head"))
    assert _version(database) == HEAD

    flags = _notnull_flags(database, "meal_entries")
    for name in ("protein", "carbs", "fat", "base_protein", "base_carbs", "base_fat"):
        assert flags[name] == 0, name
    assert flags["calories"] == 1

    # A lingering server default would turn an explicit NULL back into 0.
    info = {row[1]: row for row in _query(database, "PRAGMA table_info(meal_entries)")}
    for name in ("base_protein", "base_carbs", "base_fat"):
        assert info[name][4] is None, name

    assert _query(
        database,
        "SELECT calories, protein, carbs, fat, base_protein, base_carbs, base_fat "
        "FROM meal_entries WHERE id = 1",
    ) == [(400, 30, 40, 12, 30, 40, 12)]
    assert {
        "ix_meal_entries_day", "ix_meal_entries_user_id", "ix_meals_user_day",
    } <= _indexes(database)

    _execute_script(database, """
INSERT INTO meal_entries
    (user_id, day, meal_type, name, calories, protein, carbs, fat, ingredients,
     serving_grams, base_serving_grams, base_calories, base_protein,
     base_carbs, base_fat, created_at)
VALUES (1, '2026-01-02', 'snack', 'Unknown macros', 120, NULL, NULL, NULL, '',
        100, 100, 120, NULL, NULL, NULL, '2026-01-02 00:00:00');
""")
    assert _query(
        database,
        "SELECT protein, carbs, fat FROM meal_entries WHERE name = 'Unknown macros'",
    ) == [(None, None, None)]


# ---------------------------------------------------------------------------
# PostgreSQL verification (gated by TEST_POSTGRES_URL)
#
# These tests use one disposable database and create a uniquely named schema
# per test. Every setup statement and every Alembic run is scoped to that
# schema through ``search_path``, so ``public`` and any pre-existing object are
# never touched. Each test drops only its own schema.
# ---------------------------------------------------------------------------


def _postgres_url():
    raw_url = os.environ.get("TEST_POSTGRES_URL")
    if not raw_url:
        pytest.skip("TEST_POSTGRES_URL is not set")

    from sqlalchemy.engine import make_url

    url = make_url(raw_url)
    if "test" not in (url.database or "").lower():
        pytest.skip("Refusing to run against a database name without 'test'")
    driver = url.drivername.split("+")[-1] if "+" in url.drivername else "psycopg2"
    pytest.importorskip(driver)
    return url


@pytest.fixture
def postgres_schema():
    """Provide (url, schema, engine) for one isolated PostgreSQL test."""
    from sqlalchemy import create_engine, text

    url = _postgres_url()
    engine = create_engine(url)
    schema = f"migration_test_{uuid.uuid4().hex}"
    with engine.begin() as connection:
        connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    try:
        yield url, schema, engine
    finally:
        with engine.begin() as connection:
            connection.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
        engine.dispose()


def _pg_scoped_url(url, schema):
    from sqlalchemy.engine import make_url

    parsed = make_url(url)
    return parsed.set(query={
        **dict(parsed.query),
        "options": f"-csearch_path={schema}",
    })


def _pg_run(url, schema, *args):
    return _run_alembic(_pg_scoped_url(url, schema).render_as_string(hide_password=False), *args)


def _pg_exec(engine, schema, *statements):
    from sqlalchemy import text

    with engine.begin() as connection:
        connection.execute(text(f'SET search_path TO "{schema}"'))
        for statement in statements:
            connection.execute(text(statement))


def _pg_query_all(engine, schema, sql, parameters=None):
    from sqlalchemy import text

    with engine.connect() as connection:
        connection.execute(text(f'SET search_path TO "{schema}"'))
        return [
            tuple(row)
            for row in connection.execute(text(sql), parameters or {})
        ]


def _pg_query_one(engine, schema, sql, parameters=None):
    from sqlalchemy import text

    with engine.connect() as connection:
        connection.execute(text(f'SET search_path TO "{schema}"'))
        return connection.execute(text(sql), parameters or {}).one()


def _pg_scalar(engine, schema, sql, parameters=None):
    from sqlalchemy import text

    with engine.connect() as connection:
        connection.execute(text(f'SET search_path TO "{schema}"'))
        return connection.execute(text(sql), parameters or {}).scalar_one()


def _pg_tables(engine, schema):
    from sqlalchemy import inspect

    return set(inspect(engine).get_table_names(schema=schema))


def _pg_columns(engine, schema, table):
    from sqlalchemy import inspect

    return {column["name"] for column in
            inspect(engine).get_columns(table, schema=schema)}


def _pg_indexes(engine, schema, table):
    from sqlalchemy import inspect

    return {
        index["name"]: (tuple(index.get("column_names") or ()),
                        bool(index.get("unique")))
        for index in inspect(engine).get_indexes(table, schema=schema)
    }


def _pg_schema_state(engine, schema):
    """Tables, columns and indexes, used to prove that a refusal did nothing."""
    return {
        table: (
            tuple(sorted(_pg_columns(engine, schema, table))),
            tuple(sorted(_pg_indexes(engine, schema, table))),
        )
        for table in sorted(_pg_tables(engine, schema))
    }


def _pg_data_state(engine, schema):
    return {
        table: _pg_query_all(engine, schema, f"SELECT * FROM {table} ORDER BY 1")
        for table in sorted(_pg_tables(engine, schema))
        if table != "alembic_version"
    }


def _pg_version(engine, schema):
    return _pg_scalar(engine, schema, "SELECT version_num FROM alembic_version")


def _pg_stamp_legacy(engine, schema, *statements):
    _pg_exec(
        engine,
        schema,
        "CREATE TABLE alembic_version "
        "(version_num VARCHAR(32) NOT NULL PRIMARY KEY)",
        "INSERT INTO alembic_version VALUES ('0002_add_last_city')",
        *statements,
    )


def _pg_upgrade_expecting_refusal(engine, schema, url, *fragments):
    before_schema = _pg_schema_state(engine, schema)
    before_rows = _pg_data_state(engine, schema)

    result = _pg_run(url, schema, "upgrade", "head")

    assert result.returncode != 0, f"migration unexpectedly succeeded:\n{result.stdout}"
    output = result.stdout + result.stderr
    for fragment in fragments:
        assert fragment in output, f"{fragment!r} not found in:\n{output}"
    assert _pg_version(engine, schema) == LEGACY_REVISION
    assert _pg_schema_state(engine, schema) == before_schema
    assert _pg_data_state(engine, schema) == before_rows
    return result


_PG_USERS_STATEMENTS = (
    """
    CREATE TABLE users (
        id SERIAL PRIMARY KEY,
        telegram_id BIGINT NOT NULL,
        username VARCHAR(64),
        first_name VARCHAR(128) NOT NULL,
        last_name VARCHAR(128),
        last_city VARCHAR(120),
        created_at TIMESTAMP WITH TIME ZONE NOT NULL
    )
    """,
    "CREATE UNIQUE INDEX ix_users_telegram_id ON users (telegram_id)",
    "INSERT INTO users (id, telegram_id, first_name, created_at) "
    "VALUES (1, 101, 'Legacy', NOW())",
)

_PG_NUTRITION_STATEMENTS = (
    """
    CREATE TABLE meal_entries (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        day VARCHAR(10) NOT NULL,
        meal_type VARCHAR(16) NOT NULL,
        name VARCHAR(160) NOT NULL,
        calories INTEGER NOT NULL,
        protein DOUBLE PRECISION NOT NULL,
        carbs DOUBLE PRECISION NOT NULL,
        fat DOUBLE PRECISION NOT NULL,
        ingredients TEXT NOT NULL,
        serving_grams INTEGER NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE NOT NULL
    )
    """,
    "CREATE INDEX ix_meal_entries_day ON meal_entries (day)",
    "CREATE INDEX ix_meal_entries_user_id ON meal_entries (user_id)",
    "CREATE INDEX ix_meals_user_day ON meal_entries (user_id, day)",
    """
    CREATE TABLE saved_recipes (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name VARCHAR(160) NOT NULL,
        meal_type VARCHAR(16) NOT NULL,
        ingredients JSON NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE NOT NULL
    )
    """,
    "CREATE INDEX ix_saved_recipes_user_id ON saved_recipes (user_id)",
    "CREATE INDEX ix_recipes_user_name ON saved_recipes (user_id, name)",
    "INSERT INTO meal_entries "
    "(id, user_id, day, meal_type, name, calories, protein, carbs, fat, "
    "ingredients, serving_grams, created_at) VALUES "
    "(1, 1, '2026-01-01', 'lunch', 'normal meal', 500, 20, 50, 15, '', 250, NOW()), "
    "(2, 1, '2026-01-01', 'snack', 'zero calorie macros', 0, 7, 8, 9, '', 100, NOW()), "
    "(3, 1, '2026-01-02', 'dinner', 'all zero', 0, 0, 0, 0, '', 100, NOW())",
)

_PG_FOCUS_STATEMENTS = (
    """
    CREATE TABLE focus_sessions (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        duration INTEGER NOT NULL,
        mode VARCHAR(16) NOT NULL,
        completed BOOLEAN NOT NULL,
        started_at TIMESTAMP WITH TIME ZONE NOT NULL,
        finished_at TIMESTAMP WITH TIME ZONE NOT NULL
    )
    """,
    "CREATE INDEX ix_focus_sessions_user_id ON focus_sessions (user_id)",
    "CREATE INDEX ix_focus_user_finished "
    "ON focus_sessions (user_id, finished_at)",
    "INSERT INTO focus_sessions "
    "(user_id, duration, mode, completed, started_at, finished_at) VALUES "
    "(1, 25, 'focus', true, NOW() - INTERVAL '25 minutes', NOW()), "
    "(1, 5, 'short_break', true, NOW() - INTERVAL '5 minutes', NOW())",
)

_PG_CLIENT = "33333333-3333-4333-8333-333333333333"

_PG_MEAL_COLUMNS = (
    "SELECT id, calories, protein, carbs, fat, serving_grams, "
    "base_serving_grams, base_calories, base_protein, base_carbs, base_fat "
    "FROM meal_entries ORDER BY id"
)

# A frozen, hand-written description of the PostgreSQL schema that
# `alembic upgrade head` must produce on an empty database. It is independent
# of `Base.metadata` and the ORM models, exactly like the SQLite snapshot.
_PG_EXPECTED_SCHEMA = {
    "mobile_auth_challenges": {
        "columns": {
            "id": ("INTEGER", False, "<sequence>"),
            "challenge_id": ("VARCHAR(64)", False, None),
            "nonce_hash": ("VARCHAR(64)", False, None),
            "code_challenge": ("VARCHAR(128)", False, None),
            # Fresh installs create these tables in 0001 with ORM-side defaults.
            # The SQL defaults in 0019 apply only when upgrading older databases.
            "device_name": ("VARCHAR(120)", False, None),
            "status": ("VARCHAR(16)", False, None),
            "user_id": ("INTEGER", True, None),
            "created_at": ("TIMESTAMP WITH TIME ZONE", False, None),
            "expires_at": ("TIMESTAMP WITH TIME ZONE", False, None),
            "approved_at": ("TIMESTAMP WITH TIME ZONE", True, None),
            "consumed_at": ("TIMESTAMP WITH TIME ZONE", True, None),
        },
        "indexes": {
            "ix_mobile_auth_challenges_challenge_id": (("challenge_id",), True),
            "ix_mobile_auth_challenges_nonce_hash": (("nonce_hash",), True),
            "ix_mobile_auth_challenges_user_id": (("user_id",), False),
        },
    },
    "user_sessions": {
        "columns": {
            "id": ("INTEGER", False, "<sequence>"),
            "user_id": ("INTEGER", False, None),
            "device_name": ("VARCHAR(120)", False, None),
            "access_token_hash": ("VARCHAR(64)", False, None),
            "refresh_token_hash": ("VARCHAR(64)", False, None),
            "previous_refresh_token_hash": ("VARCHAR(64)", True, None),
            "access_expires_at": ("TIMESTAMP WITH TIME ZONE", False, None),
            "refresh_expires_at": ("TIMESTAMP WITH TIME ZONE", False, None),
            "revoked_at": ("TIMESTAMP WITH TIME ZONE", True, None),
            "created_at": ("TIMESTAMP WITH TIME ZONE", False, None),
            "last_used_at": ("TIMESTAMP WITH TIME ZONE", False, None),
        },
        "indexes": {
            "ix_user_sessions_user_id": (("user_id",), False),
            "ix_user_sessions_access_token_hash": (("access_token_hash",), True),
            "ix_user_sessions_refresh_token_hash": (("refresh_token_hash",), True),
            "ix_user_sessions_previous_refresh_token_hash": (("previous_refresh_token_hash",), False),
        },
    },
    "users": {
        "columns": {
            "id": ("INTEGER", False, "<sequence>"),
            "telegram_id": ("BIGINT", False, None),
            "username": ("VARCHAR(64)", True, None),
            "first_name": ("VARCHAR(128)", False, None),
            "last_name": ("VARCHAR(128)", True, None),
            "last_city": ("VARCHAR(120)", True, None),
            "calorie_target": ("INTEGER", False, "2000"),
            "protein_target": ("INTEGER", False, "120"),
            "carbs_target": ("INTEGER", False, "250"),
            "fat_target": ("INTEGER", False, "70"),
            "water_target_ml": ("INTEGER", False, "2200"),
            "evening_reminder_hour": ("INTEGER", True, None),
            "reminder_tz_offset_min": ("INTEGER", False, "120"),
            "last_reminder_day": ("VARCHAR(10)", True, None),
            "pro_until": ("TIMESTAMP WITH TIME ZONE", True, None),
            "created_at": ("TIMESTAMP WITH TIME ZONE", False, None),
        },
        "indexes": {
            "ix_users_telegram_id": (("telegram_id",), True),
        },
    },
    "notes": {
        "columns": {
            "id": ("INTEGER", False, "<sequence>"),
            "user_id": ("INTEGER", False, None),
            "title": ("VARCHAR(200)", False, None),
            "content": ("TEXT", False, None),
            "created_at": ("TIMESTAMP WITH TIME ZONE", False, None),
            "updated_at": ("TIMESTAMP WITH TIME ZONE", False, None),
        },
        "indexes": {
            "ix_notes_user_id": (("user_id",), False),
            "ix_notes_user_updated": (("user_id", "updated_at"), False),
        },
    },
    "tasks": {
        "columns": {
            "id": ("INTEGER", False, "<sequence>"),
            "user_id": ("INTEGER", False, None),
            "title": ("VARCHAR(200)", False, None),
            "description": ("TEXT", False, None),
            "completed": ("BOOLEAN", False, None),
            "priority": ("VARCHAR(10)", False, None),
            "due_date": ("TIMESTAMP WITH TIME ZONE", True, None),
            "scheduled_date": ("VARCHAR(10)", True, None),
            "scheduled_time": ("VARCHAR(5)", True, None),
            "tags": ("JSON", True, None),
            "created_at": ("TIMESTAMP WITH TIME ZONE", False, None),
            "updated_at": ("TIMESTAMP WITH TIME ZONE", False, None),
        },
        "indexes": {
            "ix_tasks_user_id": (("user_id",), False),
            "ix_tasks_user_completed": (("user_id", "completed"), False),
            "ix_tasks_scheduled_date": (("scheduled_date",), False),
        },
    },
    "food_favorites": {
        "columns": {
            "id": ("INTEGER", False, "<sequence>"),
            "user_id": ("INTEGER", False, None),
            "food_key": ("VARCHAR(64)", False, None),
            "snapshot": ("JSON", False, None),
        },
        "indexes": {"uq_favorite_user_key": (("user_id", "food_key"), True)},
    },
    "water_logs": {
        "columns": {
            "id": ("INTEGER", False, "<sequence>"),
            "user_id": ("INTEGER", False, None),
            "day": ("VARCHAR(10)", False, None),
            "ml": ("INTEGER", False, "0"),
        },
        "indexes": {"uq_water_logs_user_day": (("user_id", "day"), True)},
    },
    "ai_usage_events": {
        "columns": {
            "id": ("INTEGER", False, "<sequence>"),
            "user_id": ("INTEGER", False, None),
            "kind": ("VARCHAR(24)", False, None),
            "created_at": ("TIMESTAMP WITH TIME ZONE", False, None),
        },
        "indexes": {
            "ix_ai_usage_events_user_created": (("user_id", "created_at"), False),
            "ix_ai_usage_events_created": (("created_at",), False),
        },
    },
    "body_weights": {
        "columns": {
            "id": ("INTEGER", False, "<sequence>"),
            "user_id": ("INTEGER", False, None),
            "day": ("VARCHAR(10)", False, None),
            "grams": ("INTEGER", False, None),
        },
        "indexes": {"uq_body_weights_user_day": (("user_id", "day"), True)},
    },
    "daily_journals": {
        "columns": {
            "id": ("INTEGER", False, "<sequence>"),
            "user_id": ("INTEGER", False, None),
            "day": ("VARCHAR(10)", False, None),
            "content": ("TEXT", False, None),
            "created_at": ("TIMESTAMP WITH TIME ZONE", False, None),
            "updated_at": ("TIMESTAMP WITH TIME ZONE", False, None),
        },
        "indexes": {
            "ix_daily_journals_user_id": (("user_id",), False),
            "uq_daily_journals_user_day": (("user_id", "day"), True),
        },
    },
    "focus_sessions": {
        "columns": {
            "id": ("INTEGER", False, "<sequence>"),
            "user_id": ("INTEGER", False, None),
            "duration": ("INTEGER", False, None),
            "mode": ("VARCHAR(16)", False, None),
            "completed": ("BOOLEAN", False, None),
            "started_at": ("TIMESTAMP WITH TIME ZONE", False, None),
            "finished_at": ("TIMESTAMP WITH TIME ZONE", False, None),
            "client_id": ("VARCHAR(36)", True, None),
        },
        "indexes": {
            "ix_focus_sessions_user_id": (("user_id",), False),
            "ix_focus_user_finished": (("user_id", "finished_at"), False),
            "uq_focus_sessions_user_client": (("user_id", "client_id"), True),
        },
    },
    "meal_entries": {
        "columns": {
            "id": ("INTEGER", False, "<sequence>"),
            "user_id": ("INTEGER", False, None),
            "day": ("VARCHAR(10)", False, None),
            "meal_type": ("VARCHAR(16)", False, None),
            "name": ("VARCHAR(160)", False, None),
            "calories": ("INTEGER", False, None),
            "protein": ("DOUBLE PRECISION", True, None),
            "carbs": ("DOUBLE PRECISION", True, None),
            "fat": ("DOUBLE PRECISION", True, None),
            "ingredients": ("TEXT", False, None),
            "serving_grams": ("INTEGER", False, "100"),
            "base_serving_grams": ("INTEGER", False, "100"),
            "base_calories": ("DOUBLE PRECISION", False, "0"),
            "base_protein": ("DOUBLE PRECISION", True, None),
            "base_carbs": ("DOUBLE PRECISION", True, None),
            "base_fat": ("DOUBLE PRECISION", True, None),
            "created_at": ("TIMESTAMP WITH TIME ZONE", False, None),
        },
        "indexes": {
            "ix_meal_entries_day": (("day",), False),
            "ix_meal_entries_user_id": (("user_id",), False),
            "ix_meals_user_day": (("user_id", "day"), False),
        },
    },
    "saved_recipes": {
        "columns": {
            "id": ("INTEGER", False, "<sequence>"),
            "user_id": ("INTEGER", False, None),
            "name": ("VARCHAR(160)", False, None),
            "meal_type": ("VARCHAR(16)", False, None),
            "ingredients": ("JSON", False, None),
            "created_at": ("TIMESTAMP WITH TIME ZONE", False, None),
        },
        "indexes": {
            "ix_saved_recipes_user_id": (("user_id",), False),
            "ix_recipes_user_name": (("user_id", "name"), False),
        },
    },
    "community_foods": {
        "columns": {
            "id": ("INTEGER", False, "<sequence>"),
            "barcode": ("VARCHAR(14)", False, None),
            "barcode_prefix": ("VARCHAR(7)", True, None),
            "name": ("VARCHAR(200)", False, None),
            "normalized_name": ("VARCHAR(200)", True, None),
            "brand": ("VARCHAR(120)", False, None),
            "kcal": ("DOUBLE PRECISION", False, None),
            "protein": ("DOUBLE PRECISION", False, None),
            "carbs": ("DOUBLE PRECISION", False, None),
            "fat": ("DOUBLE PRECISION", False, None),
            "source": ("VARCHAR(32)", False, None),
            "submitted_by": ("INTEGER", False, None),
            "created_at": ("TIMESTAMP WITH TIME ZONE", False, None),
        },
        "indexes": {
            "ix_community_foods_barcode": (("barcode",), True),
            "ix_community_foods_barcode_prefix": (("barcode_prefix",), False),
            "ix_community_foods_normalized": (("normalized_name",), False),
            "ix_community_foods_normalized_prefix": (("normalized_name",), False),
            "ix_community_foods_prefix": (("barcode_prefix",), False),
            "ix_community_foods_submitted_by": (("submitted_by",), False),
        },
    },
    "catalog_foods": {
        "columns": {
            "id": ("INTEGER", False, "<sequence>"),
            "source": ("VARCHAR(32)", False, None),
            "source_id": ("VARCHAR(200)", True, None),
            "name": ("VARCHAR(200)", False, None),
            "name_original": ("VARCHAR(200)", True, None),
            "name_ru": ("VARCHAR(200)", True, None),
            "name_uk": ("VARCHAR(200)", True, None),
            "category": ("VARCHAR(80)", False, None),
            "type": ("VARCHAR(16)", False, None),
            "kcal": ("DOUBLE PRECISION", False, None),
            "protein": ("DOUBLE PRECISION", False, None),
            "carbs": ("DOUBLE PRECISION", False, None),
            "fat": ("DOUBLE PRECISION", False, None),
            "serving_size": ("DOUBLE PRECISION", False, None),
            "serving_unit": ("VARCHAR(8)", False, None),
            "preparation_state": ("VARCHAR(16)", True, None),
            "approximate": ("BOOLEAN", False, None),
            "source_url": ("VARCHAR(500)", True, None),
            "is_active": ("BOOLEAN", False, None),
            "created_at": ("TIMESTAMP WITH TIME ZONE", False, None),
            "updated_at": ("TIMESTAMP WITH TIME ZONE", False, None),
        },
        "indexes": {
            "uq_catalog_foods_source_source_id": (("source", "source_id"), True),
            "ix_catalog_foods_type_name": (("type", "name"), False),
            "ix_catalog_foods_category": (("category",), False),
            "ix_catalog_foods_active": (("is_active",), False),
        },
    },
    "personal_foods": {
        "columns": {
            "id": ("INTEGER", False, "<sequence>"),
            "user_id": ("INTEGER", False, None),
            "barcode": ("VARCHAR(14)", True, None),
            "barcode_prefix": ("VARCHAR(7)", True, None),
            "name": ("VARCHAR(200)", False, None),
            "normalized_name": ("VARCHAR(200)", True, None),
            "brand": ("VARCHAR(120)", False, None),
            "kcal": ("DOUBLE PRECISION", False, None),
            "protein": ("DOUBLE PRECISION", True, None),
            "carbs": ("DOUBLE PRECISION", True, None),
            "fat": ("DOUBLE PRECISION", True, None),
            "serving_size": ("DOUBLE PRECISION", False, None),
            "serving_unit": ("VARCHAR(8)", False, None),
            "created_at": ("TIMESTAMP WITH TIME ZONE", False, None),
            "updated_at": ("TIMESTAMP WITH TIME ZONE", False, None),
        },
        "indexes": {
            "ix_personal_foods_user_id": (("user_id",), False),
            "uq_personal_foods_user_barcode": (("user_id", "barcode"), True),
            "ix_personal_foods_user_name": (("user_id", "name"), False),
            "ix_personal_foods_normalized": (("normalized_name",), False),
        },
    },
}


def _pg_normalize_default(default):
    if default is None:
        return None
    if default.startswith("nextval("):
        return "<sequence>"
    return default


def _pg_schema_snapshot(engine, schema):
    from sqlalchemy import DateTime, inspect

    inspector = inspect(engine)
    snapshot = {}
    for table in inspector.get_table_names(schema=schema):
        if table == "alembic_version":
            continue
        columns = {}
        for column in inspector.get_columns(table, schema=schema):
            type_name = str(column["type"])
            if isinstance(column["type"], DateTime) and column["type"].timezone:
                type_name += " WITH TIME ZONE"
            columns[column["name"]] = (
                type_name,
                bool(column["nullable"]),
                _pg_normalize_default(column["default"]),
            )
        snapshot[table] = {
            "columns": columns,
            "indexes": _pg_indexes(engine, schema, table),
        }
    return snapshot


def test_postgres_fresh_upgrade_matches_frozen_snapshot(postgres_schema):
    url, schema, engine = postgres_schema

    result = _pg_run(url, schema, "upgrade", "head")
    _assert_ok(result)

    assert _pg_version(engine, schema) == HEAD
    actual = _pg_schema_snapshot(engine, schema)
    actual = {
        name: {
            **value,
            # pg_trgm indexes are optional and extension-dependent; they are
            # asserted by the dedicated search schema test instead.
            "indexes": {
                index: definition
                for index, definition in value["indexes"].items()
                if not index.endswith("_trgm")
            },
        }
        for name, value in actual.items()
        if name not in GLOBAL_CATALOG_TABLES | WORKOUT_TABLES
    }
    assert set(actual) == set(_PG_EXPECTED_SCHEMA)
    for table, expected in _PG_EXPECTED_SCHEMA.items():
        assert actual[table]["columns"] == expected["columns"], table
        assert actual[table]["indexes"] == expected["indexes"], table


def test_postgres_global_catalog_foundation_schema(postgres_schema):
    url, schema, engine = postgres_schema

    result = _pg_run(url, schema, "upgrade", "head")
    _assert_ok(result)

    assert _pg_version(engine, schema) == HEAD
    tables = _pg_tables(engine, schema)
    assert GLOBAL_CATALOG_TABLES <= tables
    assert {
        "code", "license", "storage_permission", "translation_permission",
        "redistribution_permission", "approval_status",
    } <= _pg_columns(engine, schema, "food_sources")
    assert {
        "food_id", "language", "name", "translation_status",
        "review_status", "is_primary",
    } <= _pg_columns(engine, schema, "food_translations")
    assert {
        "food_id", "reference_amount", "reference_unit", "kcal",
        "protein", "carbs", "fat", "fiber", "sugar", "sodium",
        "source_code", "source_record_id", "dataset_version", "is_primary",
    } <= _pg_columns(engine, schema, "nutrient_profiles")
    assert "food_barcodes" in tables
    assert "recipe_ingredients" in tables
    assert _pg_indexes(engine, schema, "food_translations")[
        "uq_food_translations_food_language"][1] is True
    assert _pg_indexes(engine, schema, "food_barcodes")[
        "uq_food_barcodes_barcode"][1] is True


def test_postgres_workout_foundation_schema(postgres_schema):
    url, schema, engine = postgres_schema

    result = _pg_run(url, schema, "upgrade", "head")
    _assert_ok(result)

    assert _pg_version(engine, schema) == HEAD
    tables = _pg_tables(engine, schema)
    assert WORKOUT_TABLES <= tables
    assert {
        "id", "user_id", "name", "description", "equipment", "movement_type",
        "is_system", "created_at", "updated_at",
    } <= _pg_columns(engine, schema, "exercises")
    assert {
        "id", "user_id", "name", "description", "goal", "duration_weeks",
        "start_date", "status", "created_at", "updated_at",
    } <= _pg_columns(engine, schema, "workout_programs")
    assert {
        "id", "schedule_entry_id", "source_exercise_id",
        "source_template_exercise_id", "exercise_name_snapshot",
        "sort_order", "notes", "rest_seconds", "created_at", "updated_at",
    } <= _pg_columns(engine, schema, "schedule_entry_exercises")
    assert {
        "id", "schedule_entry_exercise_id", "set_number", "set_type",
        "target_reps_min", "target_reps_max", "target_weight", "target_rir",
        "target_rpe", "rest_seconds",
    } <= _pg_columns(engine, schema, "schedule_entry_sets")
    assert {
        "id", "user_id", "program_id", "program_week_id", "template_id",
        "name", "status", "started_at", "finished_at", "duration_seconds",
        "notes", "client_id", "client_fingerprint", "created_at", "updated_at",
    } <= _pg_columns(engine, schema, "workout_sessions")
    assert {
        "id", "session_id", "source_exercise_id", "exercise_name_snapshot",
        "sort_order", "notes", "status", "operation_key",
        "operation_fingerprint", "created_at", "updated_at",
    } <= _pg_columns(engine, schema, "workout_session_exercises")
    assert {
        "id", "session_exercise_id", "set_number", "set_type",
        "target_reps_min", "target_reps_max", "target_weight", "target_rir",
        "target_rpe", "actual_reps", "actual_weight", "actual_rir",
        "actual_rpe", "completed", "completed_at", "rest_seconds", "notes",
        "operation_key", "operation_fingerprint",
    } <= _pg_columns(engine, schema, "workout_session_sets")
    assert _pg_indexes(engine, schema, "workout_programs")[
        "uq_workout_programs_active_user"][1] is True
    assert "ix_schedule_entry_exercises_entry_order" in _pg_indexes(
        engine, schema, "schedule_entry_exercises"
    )
    assert "uq_schedule_entry_exercises_source" in _pg_indexes(
        engine, schema, "schedule_entry_exercises"
    )

    from sqlalchemy import text

    with engine.connect() as connection:
        assert connection.execute(text(
            f'SELECT COUNT(*) FROM "{schema}".muscle_groups'
        )).scalar() == 16
        assert connection.execute(text(
            f'SELECT COUNT(*) FROM "{schema}".exercises WHERE is_system'
        )).scalar() >= 20


def test_postgres_catalog_cleanup_schema(postgres_schema):
    url, schema, engine = postgres_schema

    _assert_ok(_pg_run(url, schema, "upgrade", "head"))

    assert _pg_version(engine, schema) == HEAD
    for table in ("food_barcodes", "food_servings", "nutrient_profiles"):
        indexes = set(_pg_indexes(engine, schema, table))
        assert f"ix_{table}_food_id" in indexes, table
        assert f"ix_{table}_food" not in indexes, table

    builtin = _pg_query_one(
        engine, schema,
        "SELECT license, limitations FROM food_sources WHERE code = 'builtin'",
    )
    assert "CC0" in builtin[0]
    assert "origin" in builtin[1].lower()


def test_postgres_multilingual_search_schema_and_backfill(postgres_schema):
    url, schema, engine = postgres_schema
    _assert_ok(_pg_run(url, schema, "upgrade", "0007_catalog_cleanup"))

    statements = [
        "DROP TABLE food_search_terms",
        "ALTER TABLE community_foods DROP COLUMN normalized_name",
    ] + [part.strip() for part in _SEARCH_LEGACY_SQL.split(";") if part.strip()]
    _pg_exec(engine, schema, *statements)

    _assert_ok(_pg_run(url, schema, "upgrade", "head"))
    assert _pg_version(engine, schema) == HEAD

    assert "food_search_terms" in _pg_tables(engine, schema)
    assert "normalized_name" in _pg_columns(engine, schema, "community_foods")
    assert _pg_query_one(
        engine, schema,
        "SELECT normalized_name FROM community_foods WHERE id = 1",
    ) == ("cafe au lait",)
    terms = set(_pg_query_all(
        engine, schema,
        "SELECT language, term_type, normalized FROM food_search_terms WHERE food_id = 1",
    ))
    assert ("und", "canonical", "potato") in terms
    assert ("ru", "translation", "картофель") in terms
    assert ("uk", "translation", "картопля") in terms
    assert ("ru", "alias", "картошка") in terms
    normalized = {row[2] for row in terms}
    assert {"kartofel", "kartoshka", "kartoplia", "kartoplya"} <= normalized

    assert {
        "uq_food_search_terms",
        "ix_food_search_terms_normalized",
        "ix_food_search_terms_normalized_prefix",
    } <= set(_pg_indexes(engine, schema, "food_search_terms"))
    assert "ix_community_foods_normalized" in _pg_indexes(
        engine, schema, "community_foods"
    )
    if _pg_scalar(
        engine, schema,
        "SELECT count(*) FROM pg_available_extensions WHERE name = 'pg_trgm'",
    ):
        assert "ix_food_search_terms_normalized_trgm" in _pg_indexes(
            engine, schema, "food_search_terms"
        )
        assert "ix_community_foods_normalized_trgm" in _pg_indexes(
            engine, schema, "community_foods"
        )


def test_postgres_recipe_composition_schema(postgres_schema):
    url, schema, engine = postgres_schema

    _assert_ok(_pg_run(url, schema, "upgrade", "head"))

    assert _pg_version(engine, schema) == HEAD
    assert "recipe_details" in _pg_tables(engine, schema)
    assert {
        "preparation_state", "edible_portion", "nutrient_snapshot",
    } <= _pg_columns(engine, schema, "recipe_ingredients")
    assert {
        "food_id", "cooked_weight_grams", "uncooked_weight_grams",
        "portion_count", "quality", "calculation_method",
    } <= _pg_columns(engine, schema, "recipe_details")


def test_postgres_legacy_migration_preserves_data(postgres_schema):
    """Legacy 0002 with Nutrition tables and user data is reconciled in place."""
    url, schema, engine = postgres_schema
    _pg_stamp_legacy(engine, schema, *_PG_USERS_STATEMENTS,
                     *_PG_FOCUS_STATEMENTS, *_PG_NUTRITION_STATEMENTS)

    result = _pg_run(url, schema, "upgrade", "head")
    _assert_ok(result)

    assert _pg_version(engine, schema) == HEAD
    assert _pg_query_one(engine, schema,
                         "SELECT calorie_target, protein_target, carbs_target, "
                         "fat_target FROM users WHERE id = 1") == (2000, 120, 250, 70)
    rows = _pg_query_all(engine, schema, _PG_MEAL_COLUMNS)
    assert {row[0]: row for row in rows} == {
        1: (1, 500, 20, 50, 15, 250, 250, 500, 20, 50, 15),
        2: (2, 0, 7, 8, 9, 100, 100, 0, 7, 8, 9),
        3: (3, 0, 0, 0, 0, 100, 100, 0, 0, 0, 0),
    }
    assert _pg_scalar(engine, schema,
                      "SELECT COUNT(*) FROM community_foods") == 0
    assert _pg_indexes(engine, schema, "community_foods")[
        "ix_community_foods_barcode"][1] is True


def test_postgres_legacy_without_nutrition_creates_tables(postgres_schema):
    url, schema, engine = postgres_schema
    _pg_stamp_legacy(engine, schema, *_PG_USERS_STATEMENTS,
                     *_PG_FOCUS_STATEMENTS)

    result = _pg_run(url, schema, "upgrade", "head")
    _assert_ok(result)

    assert _pg_version(engine, schema) == HEAD
    assert {"meal_entries", "saved_recipes", "community_foods"} <= _pg_tables(
        engine, schema)
    assert _pg_query_one(engine, schema,
                         "SELECT telegram_id, first_name FROM users WHERE id = 1"
                         ) == (101, "Legacy")
    assert _pg_query_one(engine, schema,
                         "SELECT calorie_target, protein_target, carbs_target, "
                         "fat_target FROM users WHERE id = 1") == (2000, 120, 250, 70)
    assert _pg_scalar(engine, schema,
                      "SELECT COUNT(*) FROM meal_entries") == 0


def test_postgres_interrupted_ddl_prefix_is_reconstructed(postgres_schema):
    url, schema, engine = postgres_schema
    _pg_stamp_legacy(
        engine, schema, *_PG_USERS_STATEMENTS, *_PG_FOCUS_STATEMENTS,
        *_PG_NUTRITION_STATEMENTS,
        "ALTER TABLE meal_entries "
        "ADD COLUMN base_serving_grams INTEGER NOT NULL DEFAULT 100",
    )

    result = _pg_run(url, schema, "upgrade", "head")
    _assert_ok(result)

    assert _pg_version(engine, schema) == HEAD
    rows = _pg_query_all(engine, schema, _PG_MEAL_COLUMNS)
    assert {row[0]: row for row in rows} == {
        1: (1, 500, 20, 50, 15, 250, 250, 500, 20, 50, 15),
        2: (2, 0, 7, 8, 9, 100, 100, 0, 7, 8, 9),
        3: (3, 0, 0, 0, 0, 100, 100, 0, 0, 0, 0),
    }


def test_postgres_suspicious_partial_base_is_refused_without_ddl(postgres_schema):
    url, schema, engine = postgres_schema
    _pg_stamp_legacy(
        engine, schema, *_PG_USERS_STATEMENTS, *_PG_NUTRITION_STATEMENTS,
        "ALTER TABLE meal_entries "
        "ADD COLUMN base_calories DOUBLE PRECISION NOT NULL DEFAULT 0",
        "ALTER TABLE meal_entries "
        "ADD COLUMN base_protein DOUBLE PRECISION NOT NULL DEFAULT 0",
        "ALTER TABLE meal_entries "
        "ADD COLUMN base_carbs DOUBLE PRECISION NOT NULL DEFAULT 0",
        "ALTER TABLE meal_entries "
        "ADD COLUMN base_fat DOUBLE PRECISION NOT NULL DEFAULT 0",
        "UPDATE meal_entries SET base_calories = 500, base_protein = 20 "
        "WHERE id = 1",
    )

    _pg_upgrade_expecting_refusal(
        engine, schema, url, "base_serving_grams", "base_calories", "500",
        "refuses")
    # No DDL from `_ensure_users` may have survived the refusal.
    assert "calorie_target" not in _pg_columns(engine, schema, "users")
    assert "base_serving_grams" not in _pg_columns(
        engine, schema, "meal_entries")


def test_postgres_missing_users_columns_are_refused(postgres_schema):
    url, schema, engine = postgres_schema
    _pg_exec(
        engine,
        schema,
        "CREATE TABLE users ("
        "id SERIAL PRIMARY KEY, first_name VARCHAR(128) NOT NULL, "
        "last_city VARCHAR(120), "
        "created_at TIMESTAMP WITH TIME ZONE NOT NULL)",
        "INSERT INTO users (id, first_name, created_at) "
        "VALUES (1, 'Broken', NOW())",
        "CREATE TABLE sentinel (id INTEGER PRIMARY KEY, value TEXT NOT NULL)",
        "INSERT INTO sentinel VALUES (1, 'keep-me')",
        "CREATE TABLE alembic_version "
        "(version_num VARCHAR(32) NOT NULL PRIMARY KEY)",
        "INSERT INTO alembic_version VALUES ('0002_add_last_city')",
    )

    _pg_upgrade_expecting_refusal(
        engine, schema, url, "Cannot reconcile the users table", "telegram_id")
    assert _pg_scalar(engine, schema,
                      "SELECT value FROM sentinel WHERE id = 1") == "keep-me"


def test_postgres_index_name_collision_is_refused(postgres_schema):
    url, schema, engine = postgres_schema
    _pg_stamp_legacy(
        engine, schema, *_PG_USERS_STATEMENTS, *_PG_NUTRITION_STATEMENTS,
        "CREATE TABLE sentinel (id INTEGER PRIMARY KEY)",
        "CREATE INDEX ix_community_foods_barcode ON sentinel (id)",
    )

    _pg_upgrade_expecting_refusal(
        engine, schema, url, "ix_community_foods_barcode", "sentinel")


def test_postgres_existing_index_with_wrong_structure_is_refused(postgres_schema):
    url, schema, engine = postgres_schema
    _pg_stamp_legacy(
        engine, schema, *_PG_USERS_STATEMENTS, *_PG_NUTRITION_STATEMENTS,
        "DROP INDEX ix_meal_entries_day",
        "CREATE INDEX ix_meal_entries_day ON meal_entries (meal_type)",
    )

    _pg_upgrade_expecting_refusal(
        engine, schema, url, "ix_meal_entries_day", "meal_type", "day")


def test_postgres_repeated_upgrade_is_noop(postgres_schema):
    url, schema, engine = postgres_schema
    _assert_ok(_pg_run(url, schema, "upgrade", "head"))
    _pg_exec(
        engine,
        schema,
        "INSERT INTO users (id, telegram_id, first_name, created_at) "
        "VALUES (1, 101, 'Repeat', NOW())",
        "INSERT INTO meal_entries "
        "(id, user_id, day, meal_type, name, calories, protein, carbs, fat, "
        "ingredients, serving_grams, base_serving_grams, base_calories, "
        "base_protein, base_carbs, base_fat, created_at) VALUES "
        "(1, 1, '2026-01-01', 'lunch', 'resized', 1000, 40, 80, 20, '', "
        "500, 250, 500, 20, 50, 15, NOW())",
    )

    _assert_ok(_pg_run(url, schema, "upgrade", "head"))
    _assert_ok(_pg_run(url, schema, "stamp", LEGACY_REVISION))
    _assert_ok(_pg_run(url, schema, "upgrade", "head"))

    assert _pg_version(engine, schema) == HEAD
    assert _pg_query_one(engine, schema, _PG_MEAL_COLUMNS) == (
        1, 1000, 40, 80, 20, 500, 250, 500, 20, 50, 15)


def test_postgres_downgrade_is_refused(postgres_schema):
    url, schema, engine = postgres_schema
    _assert_ok(_pg_run(url, schema, "upgrade", "head"))
    _pg_exec(
        engine,
        schema,
        "INSERT INTO users (id, telegram_id, first_name, created_at) "
        "VALUES (1, 101, 'Keep', NOW())",
        "INSERT INTO focus_sessions "
        "(user_id, duration, mode, completed, started_at, finished_at, client_id) "
        f"VALUES (1, 25, 'focus', true, NOW(), NOW(), '{_PG_CLIENT}')",
    )

    result = _pg_run(url, schema, "downgrade", "-1")

    assert result.returncode != 0
    assert "forward-only" in (result.stdout + result.stderr)
    assert _pg_version(engine, schema) == HEAD
    assert {"users", "meal_entries", "saved_recipes", "community_foods"} <= \
        _pg_tables(engine, schema)
    assert _pg_query_one(
        engine, schema,
        "SELECT user_id, client_id FROM focus_sessions",
    ) == (1, _PG_CLIENT)
    assert _pg_indexes(engine, schema, "focus_sessions")[
        "uq_focus_sessions_user_client"] == (("user_id", "client_id"), True)


def test_postgres_focus_legacy_sessions_get_null_client_id(postgres_schema):
    url, schema, engine = postgres_schema
    _pg_stamp_legacy(engine, schema, *_PG_USERS_STATEMENTS, *_PG_FOCUS_STATEMENTS)

    _assert_ok(_pg_run(url, schema, "upgrade", "head"))

    assert _pg_version(engine, schema) == HEAD
    assert _pg_query_all(
        engine, schema,
        "SELECT id, duration, mode, client_id FROM focus_sessions ORDER BY id",
    ) == [(1, 25, "focus", None), (2, 5, "short_break", None)]
    assert _pg_indexes(engine, schema, "focus_sessions")[
        "uq_focus_sessions_user_client"] == (("user_id", "client_id"), True)

    # The composite index is unique per user and allows many NULL rows.
    from sqlalchemy.exc import IntegrityError

    with pytest.raises(IntegrityError):
        _pg_exec(
            engine,
            schema,
            "INSERT INTO focus_sessions "
            "(user_id, duration, mode, completed, started_at, finished_at, client_id) "
            f"VALUES (1, 25, 'focus', true, NOW(), NOW(), '{_PG_CLIENT}')",
            "INSERT INTO focus_sessions "
            "(user_id, duration, mode, completed, started_at, finished_at, client_id) "
            f"VALUES (1, 5, 'short_break', true, NOW(), NOW(), '{_PG_CLIENT}')",
        )

    _pg_exec(
        engine,
        schema,
        "INSERT INTO users (id, telegram_id, first_name, created_at) "
        "VALUES (2, 202, 'Two', NOW())",
        "INSERT INTO focus_sessions "
        "(user_id, duration, mode, completed, started_at, finished_at, client_id) "
        f"VALUES (2, 25, 'focus', true, NOW(), NOW(), '{_PG_CLIENT}')",
        "INSERT INTO focus_sessions "
        "(user_id, duration, mode, completed, started_at, finished_at, client_id) "
        "VALUES (1, 25, 'focus', true, NOW(), NOW(), NULL)",
        "INSERT INTO focus_sessions "
        "(user_id, duration, mode, completed, started_at, finished_at, client_id) "
        "VALUES (1, 25, 'focus', true, NOW(), NOW(), NULL)",
    )

    assert _pg_scalar(engine, schema, "SELECT COUNT(*) FROM focus_sessions") == 5
    assert _pg_scalar(
        engine, schema,
        "SELECT COUNT(*) FROM focus_sessions WHERE client_id = :client",
        {"client": _PG_CLIENT},
    ) == 1


def test_postgres_mid_migration_failure_rolls_back_ddl(postgres_schema):
    """PostgreSQL DDL is transactional: a failure after partial DDL rolls back."""
    url, schema, engine = postgres_schema
    _pg_stamp_legacy(
        engine, schema, *_PG_USERS_STATEMENTS, *_PG_FOCUS_STATEMENTS,
        *_PG_NUTRITION_STATEMENTS,
        "CREATE VIEW community_foods AS SELECT id, first_name FROM users",
    )

    failed = _pg_run(url, schema, "upgrade", "head")

    assert failed.returncode != 0
    assert "community_foods" in (failed.stdout + failed.stderr)
    # Alembic wrote no new revision and every earlier DDL was rolled back.
    assert _pg_version(engine, schema) == LEGACY_REVISION
    assert "calorie_target" not in _pg_columns(engine, schema, "users")
    assert "base_serving_grams" not in _pg_columns(
        engine, schema, "meal_entries")
    assert _pg_query_all(
        engine, schema,
        "SELECT id, calories, protein, carbs, fat, serving_grams "
        "FROM meal_entries ORDER BY id") == [
        (1, 500, 20, 50, 15, 250),
        (2, 0, 7, 8, 9, 100),
        (3, 0, 0, 0, 0, 100),
    ]

    # After removing the conflicting view a retry completes normally.
    _pg_exec(engine, schema, "DROP VIEW community_foods")
    _assert_ok(_pg_run(url, schema, "upgrade", "head"))

    assert _pg_version(engine, schema) == HEAD
    rows = _pg_query_all(engine, schema, _PG_MEAL_COLUMNS)
    assert {row[0]: row for row in rows} == {
        1: (1, 500, 20, 50, 15, 250, 250, 500, 20, 50, 15),
        2: (2, 0, 7, 8, 9, 100, 100, 0, 7, 8, 9),
        3: (3, 0, 0, 0, 0, 100, 100, 0, 0, 0, 0),
    }


def test_restore_predicate_check_rejects_broad_or_negated_predicates(postgres_schema):
    """Exact predicate SQL from scripts/restore-postgres.sh accepts PG16 casts and rejects AND/OR/NOT."""
    from sqlalchemy import text

    _url, schema, engine = postgres_schema
    _pg_exec(
        engine,
        schema,
        "CREATE TABLE predicate_probe (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, status VARCHAR(16) NOT NULL)",
    )
    predicate_sql = (
        "SELECT count(*) FROM pg_index i "
        "JOIN pg_class c ON c.oid = i.indexrelid "
        "JOIN pg_class t ON t.oid = i.indrelid "
        "JOIN pg_namespace n ON n.oid = t.relnamespace "
        "WHERE n.nspname = %s AND t.relname = 'predicate_probe' AND c.relname = %s "
        "AND i.indisunique = true "
        "AND regexp_replace(regexp_replace("
        "lower(coalesce(substring(pg_get_indexdef(i.indexrelid) FROM '(?i)\\mwhere\\s+(.*)$'), '')), "
        "'::(?:double\\s+precision|character\\s+varying|timestamp\\s+with(?:out)?\\s+time\\s+zone|[a-z_]+)(?:\\[\\])?', '', 'g'), "
        "'[\\s()\"]', '', 'g') = 'status=''in_progress'''"
    )

    cases = [
        ("ix_valid_plain", "CREATE UNIQUE INDEX ix_valid_plain ON predicate_probe (user_id) WHERE (status = 'in_progress')", 1),
        ("ix_valid_cast", "CREATE UNIQUE INDEX ix_valid_cast ON predicate_probe (user_id) WHERE ((status)::character varying = 'in_progress'::text)", 1),
        ("ix_invalid_and", "CREATE UNIQUE INDEX ix_invalid_and ON predicate_probe (user_id) WHERE (status = 'in_progress' AND user_id > 0)", 0),
        ("ix_invalid_or", "CREATE UNIQUE INDEX ix_invalid_or ON predicate_probe (user_id) WHERE (status = 'in_progress' OR status = 'completed')", 0),
        ("ix_invalid_not", "CREATE UNIQUE INDEX ix_invalid_not ON predicate_probe (user_id) WHERE (NOT (status = 'in_progress'))", 0),
        ("ix_invalid_neq", "CREATE UNIQUE INDEX ix_invalid_neq ON predicate_probe (user_id) WHERE (status <> 'in_progress')", 0),
        ("ix_invalid_unfiltered", "CREATE UNIQUE INDEX ix_invalid_unfiltered ON predicate_probe (user_id)", 0),
    ]
    with engine.begin() as conn:
        conn.execute(text(f'SET LOCAL search_path TO "{schema}"'))
        for idx_name, ddl, expected in cases:
            conn.execute(text(ddl))
            count = conn.exec_driver_sql(predicate_sql, (schema, idx_name)).scalar()
            assert count == expected, f"{idx_name}: expected {expected}, got {count}"
