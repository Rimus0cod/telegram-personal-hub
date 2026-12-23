"""Migration governance: frozen revisions, one head, one-shot service, lock."""

import hashlib
import importlib.util
import json
import os
import subprocess
import sys
import uuid
from pathlib import Path

import pytest
import yaml
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

from app.core.migration_lock import MIGRATION_LOCK_ID, migration_lock

BACKEND_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = BACKEND_DIR.parent

# SHA-256 of the published revision files with line endings normalized to LF.
# Editing a published migration must fail this test and requires a new revision.
FROZEN_REVISIONS = {
    "0001_initial.py": "9a568c026796e971e8666f16f9556d6100449d7c95278e557fab4359b2b44779",
    "0002_add_last_city.py": "f254f77e93b11cd52f2605593eacb71e34f6e205fcdb2333af13391234841773",
    "0003_nutrition_schema.py": "2a7c9b00f4711d96dbe108a9983e0056208d416840ad31e06afe77e3f4f7e313",
    "0004_focus_session_client_id.py": "373082f525617fba49e8885d64f9e2eda5e6688a676757193833118da2042253",
    "0005_catalog_foods.py": "52227dca8e6bfb01d67a76a816572e8984863d35183f27313445e4aaa1fcdd58",
    "0006_global_catalog.py": "b416f8d85663b5027f76601d3221126204bd2fb4a7238e2cea9bd4d2eab5ff8f",
    "0007_catalog_cleanup.py": "9d42422945414cfc38e3a86b76ae1a3cd01efc4d0d82141d6ebd201e1427f45c",
    "0008_multilingual_search.py": "2934956a075845bf67d4f8ef81cdb176f68a0f103c44b2b77384949ea7bf8214",
    "0009_recipe_composition.py": "72ef1b6598ea6f9556005065b3638edf0e02f982b9b8400d5c93277439a21ba5",
    "0010_personal_foods.py": "823d3f55d1db45eef5e88f359b336d8a7ef532032d5063d2dd895a484a4bd10c",
    "0011_personal_food_nullable_macros.py": "63f6ef5a80d58f073939c33f497f7295dd22a7f5b71f1ec4464776614cc61099",
    "0012_meal_nullable_macros.py": "b33b5dac1b253cdd32bacbcffaff6e21afa73f451fb56e035caa56a4a8b7c2da",
    "0013_daily_planner.py": "746dafd68685cbe60da7e2b57afec52e553a4d0627fb730dc4db4b4db407be06",
    "0014_workout_foundation.py": "9447ae4ac9e682b50d8118225f9c32bb1eab3400fa9d5f3855f20f0db138990a",
    "0015_workout_weekly_snapshots.py": "7bc642b459385822d2e5907b68c57c896f4c5b19e72002485ef1a8ca644040d4",
    "0016_workout_integrity.py": "ce6e0ae39d582132782307b51776ce27bd0cd81df4b6c4e86dea9b479d1b5461",  # ebbcfea: PG16 multi-word type cast hotfix
    "0017_workout_sessions.py": "4ba19486bd442aa5b6a239f31d92ff17552b2c1ef2ae0a2446e61fc2a028c44c",
    "0018_session_integrity.py": "8493e5bd45109fc08484da59eff0b4b509acc277a14e24723cf4dbdb225ce8e4",
    "0019_mobile_auth_sessions.py": "ec1f96c883ba682db978478ad6e83e5210baa20d3f1da830d6dd8e1af8671fe0",
    "0020_body_weights.py": "ccbb1f3c12a33f8727ef8a70d0789136808934f8f20ee7180c4d62c6a0075ad4",
    "0021_food_favorites.py": "2eaf59f56db6b0334a9f7191faa0ac8b933684d9aeb26b0b874a5b06d21daf68",
}

LATEST_REVISION = "0024_pro_and_ai_usage"

EXPECTED_CHAIN = {
    "0001_initial": None,
    "0002_add_last_city": "0001_initial",
    "0003_nutrition_schema": "0002_add_last_city",
    "0004_focus_session_client_id": "0003_nutrition_schema",
    "0005_catalog_foods": "0004_focus_session_client_id",
    "0006_global_catalog": "0005_catalog_foods",
    "0007_catalog_cleanup": "0006_global_catalog",
    "0008_multilingual_search": "0007_catalog_cleanup",
    "0009_recipe_composition": "0008_multilingual_search",
    "0010_personal_foods": "0009_recipe_composition",
    "0011_personal_food_nulls": "0010_personal_foods",
    "0012_meal_nullable_macros": "0011_personal_food_nulls",
    "0013_daily_planner": "0012_meal_nullable_macros",
    "0014_workout_foundation": "0013_daily_planner",
    "0015_workout_weekly_snapshots": "0014_workout_foundation",
    "0016_workout_integrity": "0015_workout_weekly_snapshots",
    "0017_workout_sessions": "0016_workout_integrity",
    "0018_session_integrity": "0017_workout_sessions",
    "0019_mobile_auth_sessions": "0018_session_integrity",
    "0020_body_weights": "0019_mobile_auth_sessions",
    "0021_food_favorites": "0020_body_weights",
    "0022_water_logs": "0021_food_favorites",
    "0023_evening_reminders": "0022_water_logs",
    "0024_pro_and_ai_usage": "0023_evening_reminders",
}


def _script_directory():
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    return ScriptDirectory.from_config(config)


def test_published_migrations_are_frozen():
    versions = BACKEND_DIR / "alembic" / "versions"
    for name, expected in FROZEN_REVISIONS.items():
        data = (versions / name).read_bytes().replace(b"\r\n", b"\n")
        assert hashlib.sha256(data).hexdigest() == expected, name


def test_exactly_one_head_and_a_linear_chain():
    script = _script_directory()
    assert script.get_heads() == [LATEST_REVISION]

    revisions = {revision.revision: revision.down_revision for revision in script.walk_revisions()}
    assert revisions == EXPECTED_CHAIN
    assert len(revisions) == len(EXPECTED_CHAIN)


def test_backend_image_does_not_run_migrations():
    dockerfile = (BACKEND_DIR / "Dockerfile").read_text(encoding="utf-8")
    cmd_lines = [
        line[len("CMD "):] for line in dockerfile.splitlines() if line.startswith("CMD ")
    ]
    assert cmd_lines, "Dockerfile has no CMD"
    command = json.loads(cmd_lines[-1])
    assert command[0] == "uvicorn"
    assert all("alembic" not in part.lower() for part in command)


def test_compose_uses_a_one_shot_migration_service():
    compose = yaml.safe_load(
        (REPO_ROOT / "docker-compose.yml").read_text(encoding="utf-8")
    )
    services = compose["services"]
    migrate = services["migrate"]
    backend = services["backend"]
    bot = services["bot"]

    assert migrate["command"] == [
        "alembic",
        "-c",
        "/app/alembic.ini",
        "upgrade",
        "head",
    ]
    assert migrate["restart"] == "no"
    assert "ports" not in migrate
    assert migrate["depends_on"]["db"]["condition"] == "service_healthy"
    assert (
        backend["depends_on"]["migrate"]["condition"]
        == "service_completed_successfully"
    )
    assert bot["depends_on"]["backend"]["condition"] == "service_healthy"


def test_postgres_advisory_lock_blocks_and_is_released(postgres_engine):
    with postgres_engine.connect() as holder:
        with migration_lock(holder):
            with postgres_engine.connect() as other:
                acquired = other.execute(
                    text("SELECT pg_try_advisory_lock(:lock_id)"),
                    {"lock_id": MIGRATION_LOCK_ID},
                ).scalar()
                assert acquired is False


def test_postgres_advisory_lock_is_released_after_an_error(postgres_engine):
    with postgres_engine.connect() as failing:
        with pytest.raises(RuntimeError):
            with migration_lock(failing):
                raise RuntimeError("simulated migration failure")

    with postgres_engine.connect() as check:
        acquired = check.execute(
            text("SELECT pg_try_advisory_lock(:lock_id)"),
            {"lock_id": MIGRATION_LOCK_ID},
        ).scalar()
        assert acquired is True
        check.execute(
            text("SELECT pg_advisory_unlock(:lock_id)"),
            {"lock_id": MIGRATION_LOCK_ID},
        )


def test_concurrent_migrations_serialize_on_postgres():
    admin = os.environ.get("TEST_POSTGRES_ADMIN_URL")
    if not admin:
        pytest.skip("TEST_POSTGRES_ADMIN_URL is not set")

    admin_url = make_url(admin)
    database = f"hub_54c_race_{uuid.uuid4().hex[:12]}"
    admin_engine = create_engine(admin, isolation_level="AUTOCOMMIT")
    try:
        with admin_engine.connect() as connection:
            connection.execute(text(f'CREATE DATABASE "{database}"'))
        database_url = admin_url.set(database=database).render_as_string(hide_password=False)
        env = os.environ.copy()
        env["DATABASE_URL"] = database_url
        command = [
            sys.executable,
            "-m",
            "alembic",
            "-c",
            "alembic.ini",
            "upgrade",
            "head",
        ]
        processes = [
            subprocess.Popen(
                command,
                cwd=BACKEND_DIR,
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            for _ in range(2)
        ]
        outputs = [process.communicate(timeout=180) for process in processes]
        assert [process.returncode for process in processes] == [0, 0], outputs

        engine = create_engine(database_url)
        try:
            with engine.connect() as connection:
                rows = connection.execute(
                    text("SELECT version_num FROM alembic_version")
                ).fetchall()
                assert len(rows) == 1
                assert rows[0][0] == LATEST_REVISION
        finally:
            engine.dispose()
    finally:
        try:
            with admin_engine.connect() as connection:
                connection.execute(
                    text(f'DROP DATABASE IF EXISTS "{database}" WITH (FORCE)')
                )
        finally:
            admin_engine.dispose()


def test_0016_sql_normalizers_handle_postgres_multiword_casts():
    migration_path = BACKEND_DIR / "alembic" / "versions" / "0016_workout_integrity.py"
    spec = importlib.util.spec_from_file_location("m0016_workout_integrity", migration_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    assert (
        module._normalize_check(
            "(status::character varying = ANY (ARRAY['active'::character varying, 'paused'::character varying]::text[]))"
        )
        == "statusin'active','paused'"
    )
    assert (
        module._normalize_check("(actual_weight >= (0)::double precision)")
        == "actual_weight>=0"
    )
    assert (
        module._normalize_check(
            "(started_at >= '2026-01-01'::timestamp without time zone)"
        )
        == "started_at>='2026-01-01'"
    )
    assert (
        module._normalize_predicate(
            "CREATE UNIQUE INDEX uq ON workout_programs (user_id) WHERE ((status)::character varying = 'active'::character varying)"
        )
        == "status='active'"
    )


def test_restore_and_runbooks_cover_current_revision():
    script = (REPO_ROOT / "scripts/restore-postgres.sh").read_text(encoding="utf-8")
    assert any(LATEST_REVISION in line.strip().rstrip(")").split("|")
               for line in script.splitlines() if line.strip().endswith(")"))
    for name in ("DEPLOYMENT", "BACKUP_RESTORE", "MIGRATIONS"):
        assert LATEST_REVISION in (REPO_ROOT / f"docs/{name}.md").read_text(encoding="utf-8")
