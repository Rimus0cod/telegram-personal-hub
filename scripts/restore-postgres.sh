#!/usr/bin/env bash
# Restore a custom-format backup into a NEW database.
#
# This script never drops, truncates or renames a database. It refuses to
# touch existing targets and refuses production-looking names by default.
# Switching the application to the restored database is a separate, manual
# operation (see docs/BACKUP_RESTORE.md).
set -euo pipefail

usage() {
    cat >&2 <<'EOF'
Usage: RESTORE_CONFIRM=<new_db> [EXPECTED_ALEMBIC_HEAD=<rev>] \
       [PGMAINTENANCE_DB=postgres] \
       scripts/restore-postgres.sh <backup.dump> <new_db>

The target database must not exist. Connection parameters use libpq PG* env.
Supported Alembic revisions: 0002_add_last_city, 0003_nutrition_schema,
0004_focus_session_client_id, 0005_catalog_foods, 0006_global_catalog,
0007_catalog_cleanup, 0008_multilingual_search, 0009_recipe_composition,
0010_personal_foods, 0011_personal_food_nulls, 0012_meal_nullable_macros,
0013_daily_planner, 0014_workout_foundation,
0015_workout_weekly_snapshots, 0016_workout_integrity,
0017_workout_sessions, 0018_session_integrity, 0019_mobile_auth_sessions, 0020_body_weights, 0021_food_favorites.
The verification is schema-aware and never runs migrations.
Set ALLOW_PRODUCTION_RESTORE=YES only after an explicit change approval.
EOF
}

if [ "${1:-}" = "--help" ] || [ "${1:-}" = "-h" ]; then
    usage
    exit 0
fi

if [ "$#" -ne 2 ]; then
    usage
    exit 2
fi

backup="$1"
target="$2"

case "$target" in
    *[!A-Za-z0-9_]*) echo "Refusing unsafe target database name" >&2; exit 1 ;;
esac
case "$target" in
    hub|prod|production)
        if [ "${ALLOW_PRODUCTION_RESTORE:-}" != "YES" ]; then
            echo "Refusing production-like target '$target' without ALLOW_PRODUCTION_RESTORE=YES" >&2
            exit 1
        fi
        ;;
esac

if [ ! -f "$backup" ] || [ ! -r "$backup" ]; then
    echo "Backup file is missing or unreadable: $backup" >&2
    exit 1
fi

if [ "${RESTORE_CONFIRM:-}" != "$target" ]; then
    echo "Set RESTORE_CONFIRM=$target to confirm the destination explicitly" >&2
    exit 1
fi

for tool in psql createdb pg_restore; do
    command -v "$tool" >/dev/null 2>&1 || { echo "$tool is not in PATH" >&2; exit 1; }
done

if ! pg_restore --list "$backup" >/dev/null; then
    echo "Backup is not readable by pg_restore: $backup" >&2
    exit 1
fi

maintenance="${PGMAINTENANCE_DB:-postgres}"
case "$maintenance" in
    *[!A-Za-z0-9_]*) echo "PGMAINTENANCE_DB contains unsafe characters" >&2; exit 1 ;;
esac

exists="$(psql --dbname="$maintenance" --tuples-only --no-align \
    --command="SELECT 1 FROM pg_database WHERE datname = '$target'" | tr -d '\r' | tr -d '[:space:]')"
if [ -n "$exists" ]; then
    echo "Target database already exists; refusing to modify it: $target" >&2
    exit 1
fi

createdb --encoding=UTF8 --template=template0 "$target"

if ! pg_restore --exit-on-error --no-owner --no-privileges --dbname="$target" "$backup"; then
    echo "Restore failed. Target '$target' was left for inspection; no database was dropped." >&2
    exit 1
fi

head_rows=""
if ! head_rows="$(psql --dbname="$target" --tuples-only --no-align \
    --command="SELECT version_num FROM alembic_version")"; then
    echo "Restore verification failed: alembic_version is missing or unreadable" >&2
    exit 1
fi
head_rows="$(printf '%s\n' "$head_rows" | tr -d '\r' | sed '/^[[:space:]]*$/d')"
head_count="$(printf '%s\n' "$head_rows" | sed '/^[[:space:]]*$/d' | wc -l | tr -d '[:space:]')"
if [ "$head_count" -eq 0 ]; then
    echo "Restore verification failed: Alembic revision is missing from alembic_version" >&2
    exit 1
fi
if [ "$head_count" -ne 1 ]; then
    echo "Restore verification failed: expected exactly one Alembic revision, found $head_count" >&2
    exit 1
fi
head="$head_rows"
if [ -n "${EXPECTED_ALEMBIC_HEAD:-}" ] && [ "$head" != "$EXPECTED_ALEMBIC_HEAD" ]; then
    echo "Restore verification failed: Alembic head is $head, expected $EXPECTED_ALEMBIC_HEAD" >&2
    exit 1
fi

# Every supported revision has an explicit expected schema. Extra tables and
# indexes are allowed, so a database created by an older create_all() with a
# richer schema still verifies at an older revision.
CORE_TABLES="users notes tasks focus_sessions"
NUTRITION_TABLES="meal_entries saved_recipes community_foods"
GLOBAL_TABLES="food_sources food_translations food_aliases nutrient_profiles food_servings food_barcodes recipe_ingredients"
PLANNER_TABLES="daily_journals"
WORKOUT_TABLES="exercises muscle_groups exercise_muscle_groups workout_programs program_weeks workout_templates template_exercises template_exercise_sets program_schedule_entries"
SNAPSHOT_TABLES="schedule_entry_exercises schedule_entry_sets"
SESSION_TABLES="workout_sessions workout_session_exercises workout_session_sets"

BASE_INDEXES="users:ix_users_telegram_id notes:ix_notes_user_updated tasks:ix_tasks_user_completed focus_sessions:ix_focus_user_finished"
NUTRITION_INDEXES="$BASE_INDEXES meal_entries:ix_meals_user_day saved_recipes:ix_recipes_user_name community_foods:ix_community_foods_barcode"
CATALOG_INDEXES="$NUTRITION_INDEXES catalog_foods:uq_catalog_foods_source_source_id"
GLOBAL_INDEXES="$CATALOG_INDEXES food_translations:uq_food_translations_food_language nutrient_profiles:ix_nutrient_profiles_primary food_barcodes:uq_food_barcodes_barcode"
SEARCH_INDEXES="$GLOBAL_INDEXES community_foods:ix_community_foods_normalized food_search_terms:uq_food_search_terms food_search_terms:ix_food_search_terms_normalized"
FOCUS_INDEX="focus_sessions:uq_focus_sessions_user_client"
PERSONAL_INDEXES="$FOCUS_INDEX personal_foods:ix_personal_foods_user_id personal_foods:uq_personal_foods_user_barcode personal_foods:ix_personal_foods_user_name personal_foods:ix_personal_foods_normalized"
PLANNER_INDEXES="$PERSONAL_INDEXES tasks:ix_tasks_scheduled_date daily_journals:ix_daily_journals_user_id daily_journals:uq_daily_journals_user_day"
WORKOUT_INDEXES="$PLANNER_INDEXES exercises:ix_exercises_user_id exercises:ix_exercises_user_name exercises:ix_exercises_system_name exercises:ix_exercises_equipment exercise_muscle_groups:ix_exercise_muscle_groups_exercise_id exercise_muscle_groups:ix_exercise_muscle_groups_muscle workout_programs:ix_workout_programs_user_id workout_programs:ix_workout_programs_user_status workout_programs:uq_workout_programs_active_user program_weeks:ix_program_weeks_program_id workout_templates:ix_workout_templates_user_id workout_templates:ix_workout_templates_user_name template_exercises:ix_template_exercises_template_id template_exercises:ix_template_exercises_exercise_id template_exercises:ix_template_exercises_template_order template_exercise_sets:ix_template_exercise_sets_template_exercise_id program_schedule_entries:ix_program_schedule_entries_program_week_id program_schedule_entries:ix_program_schedule_entries_template_id"
SNAPSHOT_INDEXES="$WORKOUT_INDEXES schedule_entry_exercises:ix_schedule_entry_exercises_schedule_entry_id schedule_entry_exercises:ix_schedule_entry_exercises_source_exercise_id schedule_entry_exercises:ix_schedule_entry_exercises_entry_order schedule_entry_sets:ix_schedule_entry_sets_schedule_entry_exercise_id"
INTEGRITY_INDEXES="$SNAPSHOT_INDEXES schedule_entry_exercises:ix_schedule_entry_exercises_source_template_exercise_id schedule_entry_exercises:uq_schedule_entry_exercises_source"
SESSION_0017_INDEXES="$INTEGRITY_INDEXES workout_sessions:ix_workout_sessions_user_id workout_sessions:ix_workout_sessions_program_id workout_sessions:ix_workout_sessions_program_week_id workout_sessions:ix_workout_sessions_template_id workout_sessions:ix_workout_sessions_user_status workout_sessions:ix_workout_sessions_user_started workout_sessions:uq_workout_sessions_user_client workout_session_exercises:ix_workout_session_exercises_session_id workout_session_exercises:ix_workout_session_exercises_source_exercise_id workout_session_exercises:ix_workout_session_exercises_session_order workout_session_sets:ix_workout_session_sets_session_exercise_id workout_session_sets:uq_workout_session_sets_number"
SESSION_INDEXES="$SESSION_0017_INDEXES workout_sessions:uq_workout_sessions_active_user workout_session_exercises:uq_workout_session_exercises_operation workout_session_sets:uq_workout_session_sets_operation"

verify_session_integrity=no
case "$head" in
    0002_add_last_city)
        required_tables="$CORE_TABLES alembic_version"
        required_indexes="$BASE_INDEXES"
        ;;
    0003_nutrition_schema)
        required_tables="$CORE_TABLES $NUTRITION_TABLES alembic_version"
        required_indexes="$NUTRITION_INDEXES"
        ;;
    0004_focus_session_client_id)
        required_tables="$CORE_TABLES $NUTRITION_TABLES alembic_version"
        required_indexes="$NUTRITION_INDEXES $FOCUS_INDEX"
        ;;
    0005_catalog_foods)
        required_tables="$CORE_TABLES $NUTRITION_TABLES catalog_foods alembic_version"
        required_indexes="$CATALOG_INDEXES $FOCUS_INDEX"
        ;;
    0006_global_catalog)
        required_tables="$CORE_TABLES $NUTRITION_TABLES catalog_foods $GLOBAL_TABLES alembic_version"
        required_indexes="$GLOBAL_INDEXES $FOCUS_INDEX"
        ;;
    0007_catalog_cleanup)
        required_tables="$CORE_TABLES $NUTRITION_TABLES catalog_foods $GLOBAL_TABLES alembic_version"
        required_indexes="$GLOBAL_INDEXES $FOCUS_INDEX"
        ;;
    0008_multilingual_search)
        required_tables="$CORE_TABLES $NUTRITION_TABLES catalog_foods $GLOBAL_TABLES food_search_terms alembic_version"
        required_indexes="$SEARCH_INDEXES $FOCUS_INDEX"
        ;;
    0009_recipe_composition)
        required_tables="$CORE_TABLES $NUTRITION_TABLES catalog_foods $GLOBAL_TABLES recipe_details food_search_terms alembic_version"
        required_indexes="$SEARCH_INDEXES $FOCUS_INDEX"
        ;;
    0010_personal_foods|0011_personal_food_nulls|0012_meal_nullable_macros)
        required_tables="$CORE_TABLES $NUTRITION_TABLES catalog_foods $GLOBAL_TABLES recipe_details food_search_terms personal_foods alembic_version"
        required_indexes="$SEARCH_INDEXES $PERSONAL_INDEXES"
        ;;
    0013_daily_planner)
        required_tables="$CORE_TABLES $NUTRITION_TABLES catalog_foods $GLOBAL_TABLES recipe_details food_search_terms personal_foods $PLANNER_TABLES alembic_version"
        required_indexes="$SEARCH_INDEXES $PLANNER_INDEXES"
        ;;
    0014_workout_foundation)
        required_tables="$CORE_TABLES $NUTRITION_TABLES catalog_foods $GLOBAL_TABLES recipe_details food_search_terms personal_foods $PLANNER_TABLES $WORKOUT_TABLES alembic_version"
        required_indexes="$WORKOUT_INDEXES"
        ;;
    0015_workout_weekly_snapshots)
        required_tables="$CORE_TABLES $NUTRITION_TABLES catalog_foods $GLOBAL_TABLES recipe_details food_search_terms personal_foods $PLANNER_TABLES $WORKOUT_TABLES $SNAPSHOT_TABLES alembic_version"
        required_indexes="$SNAPSHOT_INDEXES"
        ;;
    0016_workout_integrity)
        required_tables="$CORE_TABLES $NUTRITION_TABLES catalog_foods $GLOBAL_TABLES recipe_details food_search_terms personal_foods $PLANNER_TABLES $WORKOUT_TABLES $SNAPSHOT_TABLES alembic_version"
        required_indexes="$INTEGRITY_INDEXES"
        ;;
    0017_workout_sessions)
        required_tables="$CORE_TABLES $NUTRITION_TABLES catalog_foods $GLOBAL_TABLES recipe_details food_search_terms personal_foods $PLANNER_TABLES $WORKOUT_TABLES $SNAPSHOT_TABLES $SESSION_TABLES alembic_version"
        required_indexes="$SESSION_0017_INDEXES"
        ;;
    0018_session_integrity|0019_mobile_auth_sessions|0020_body_weights|0021_food_favorites|0022_water_logs|0023_evening_reminders|0024_pro_and_ai_usage)
        required_tables="$CORE_TABLES $NUTRITION_TABLES catalog_foods $GLOBAL_TABLES recipe_details food_search_terms personal_foods $PLANNER_TABLES $WORKOUT_TABLES $SNAPSHOT_TABLES $SESSION_TABLES alembic_version"
        required_indexes="$SESSION_INDEXES"
        if [ "$head" != "0018_session_integrity" ]; then
            required_tables="$required_tables mobile_auth_challenges user_sessions"
            required_indexes="$required_indexes mobile_auth_challenges:ix_mobile_auth_challenges_challenge_id mobile_auth_challenges:ix_mobile_auth_challenges_nonce_hash mobile_auth_challenges:ix_mobile_auth_challenges_user_id user_sessions:ix_user_sessions_user_id user_sessions:ix_user_sessions_access_token_hash user_sessions:ix_user_sessions_refresh_token_hash user_sessions:ix_user_sessions_previous_refresh_token_hash"
        fi
        if [ "$head" = "0020_body_weights" ] || [ "$head" = "0021_food_favorites" ] || [ "$head" = "0022_water_logs" ] || [ "$head" = "0023_evening_reminders" ] || [ "$head" = "0024_pro_and_ai_usage" ]; then
            required_tables="$required_tables body_weights"
            required_indexes="$required_indexes body_weights:uq_body_weights_user_day"
        fi
        if [ "$head" = "0021_food_favorites" ] || [ "$head" = "0022_water_logs" ] || [ "$head" = "0023_evening_reminders" ] || [ "$head" = "0024_pro_and_ai_usage" ]; then
            required_tables="$required_tables food_favorites"
            required_indexes="$required_indexes food_favorites:uq_favorite_user_key"
        fi
        if [ "$head" = "0022_water_logs" ] || [ "$head" = "0023_evening_reminders" ] || [ "$head" = "0024_pro_and_ai_usage" ]; then
            required_tables="$required_tables water_logs"
            required_indexes="$required_indexes water_logs:uq_water_logs_user_day"
        fi
        if [ "$head" = "0024_pro_and_ai_usage" ]; then
            required_tables="$required_tables ai_usage_events"
            required_indexes="$required_indexes ai_usage_events:ix_ai_usage_events_user_created ai_usage_events:ix_ai_usage_events_created"
        fi
        verify_session_integrity=yes
        ;;
    *)
        echo "Restore verification failed: unsupported Alembic revision '$head' (supported: 0002_add_last_city, 0003_nutrition_schema, 0004_focus_session_client_id, 0005_catalog_foods, 0006_global_catalog, 0007_catalog_cleanup, 0008_multilingual_search, 0009_recipe_composition, 0010_personal_foods, 0011_personal_food_nulls, 0012_meal_nullable_macros, 0013_daily_planner, 0014_workout_foundation, 0015_workout_weekly_snapshots, 0016_workout_integrity, 0017_workout_sessions, 0018_session_integrity, 0019_mobile_auth_sessions, 0020_body_weights, 0021_food_favorites, 0022_water_logs, 0023_evening_reminders, 0024_pro_and_ai_usage)" >&2
        exit 1
        ;;
esac

missing_tables=""
for table in $required_tables; do
    present="$(psql --dbname="$target" --tuples-only --no-align \
        --command="SELECT to_regclass('public.$table') IS NOT NULL" \
        | tr -d '\r' | tr -d '[:space:]')"
    if [ "$present" != "t" ]; then
        missing_tables="$missing_tables $table"
    fi
done
if [ -n "$missing_tables" ]; then
    echo "Restore verification failed for $head: missing required table(s):$missing_tables" >&2
    exit 1
fi

missing_indexes=""
for pair in $required_indexes; do
    table="${pair%%:*}"
    index="${pair#*:}"
    present="$(psql --dbname="$target" --tuples-only --no-align \
        --command="SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND tablename='$table' AND indexname='$index'" \
        | tr -d '\r' | tr -d '[:space:]')"
    if [ "$present" != "1" ]; then
        missing_indexes="$missing_indexes $table:$index"
    fi
done
if [ -n "$missing_indexes" ]; then
    echo "Restore verification failed for $head: missing required index(es):$missing_indexes" >&2
    exit 1
fi

# Structural checks for the current Workout integrity head. Historical heads
# keep the schema-aware table/index contract above; the current head is checked
# against PostgreSQL catalogs for columns, keys, checks, FK actions and index
# definitions instead of trusting object names.
if [ "$head" = "0016_workout_integrity" ]; then
    structural_failure() {
        echo "Restore verification failed for $head: structural check failed: $1" >&2
        exit 1
    }

    while IFS='|' read -r table column data_type nullable max_len; do
        [ -n "$table" ] || continue
        length_clause="AND character_maximum_length IS NULL"
        if [ "$max_len" != "-" ]; then
            length_clause="AND character_maximum_length = $max_len"
        fi
        present="$(psql --dbname="$target" --tuples-only --no-align \
            --command="SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='$table' AND column_name='$column' AND data_type='$data_type' AND is_nullable='$nullable' $length_clause" \
            | tr -d '\r' | tr -d '[:space:]')"
        [ "$present" = "1" ] || structural_failure "column $table.$column has the wrong type or nullability"
    done <<'EOF'
exercises|user_id|integer|YES|-
exercises|is_system|boolean|NO|-
exercises|name|character varying|NO|120
workout_programs|user_id|integer|NO|-
workout_programs|duration_weeks|integer|NO|-
workout_programs|status|character varying|NO|16
program_weeks|week_number|integer|NO|-
program_schedule_entries|template_id|integer|YES|-
template_exercise_sets|target_reps_min|integer|NO|-
template_exercise_sets|target_weight|double precision|YES|-
schedule_entry_exercises|source_template_exercise_id|integer|YES|-
schedule_entry_exercises|source_exercise_id|integer|YES|-
schedule_entry_exercises|exercise_name_snapshot|character varying|NO|120
schedule_entry_sets|set_number|integer|NO|-
EOF

    for table in exercises muscle_groups exercise_muscle_groups workout_programs program_weeks workout_templates template_exercises template_exercise_sets program_schedule_entries schedule_entry_exercises schedule_entry_sets; do
        present="$(psql --dbname="$target" --tuples-only --no-align \
            --command="SELECT count(*) FROM pg_constraint WHERE contype='p' AND conrelid='public.$table'::regclass AND pg_get_constraintdef(oid) = 'PRIMARY KEY (id)'" \
            | tr -d '\r' | tr -d '[:space:]')"
        [ "$present" = "1" ] || structural_failure "table $table does not have PRIMARY KEY (id)"
    done

    while IFS='|' read -r child column parent action; do
        [ -n "$child" ] || continue
        present="$(psql --dbname="$target" --tuples-only --no-align \
            --command="SELECT count(*) FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey) JOIN pg_class p ON p.oid=c.confrelid WHERE c.contype='f' AND c.conrelid='public.$child'::regclass AND a.attname='$column' AND p.relname='$parent' AND c.confdeltype='$action'" \
            | tr -d '\r' | tr -d '[:space:]')"
        [ "$present" = "1" ] || structural_failure "foreign key $child.$column -> $parent has the wrong ON DELETE action"
    done <<'EOF'
exercises|user_id|users|c
exercise_muscle_groups|exercise_id|exercises|c
exercise_muscle_groups|muscle_group_id|muscle_groups|r
workout_programs|user_id|users|c
program_weeks|program_id|workout_programs|c
workout_templates|user_id|users|c
template_exercises|template_id|workout_templates|c
template_exercises|exercise_id|exercises|r
template_exercise_sets|template_exercise_id|template_exercises|c
program_schedule_entries|program_week_id|program_weeks|c
program_schedule_entries|template_id|workout_templates|n
schedule_entry_exercises|schedule_entry_id|program_schedule_entries|c
schedule_entry_exercises|source_template_exercise_id|template_exercises|n
schedule_entry_exercises|source_exercise_id|exercises|n
schedule_entry_sets|schedule_entry_exercise_id|schedule_entry_exercises|c
EOF

    while IFS='|' read -r table constraint fragment; do
        [ -n "$table" ] || continue
        present="$(psql --dbname="$target" --tuples-only --no-align \
            --command="SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='public.$table'::regclass AND conname='$constraint' AND lower(regexp_replace(regexp_replace(pg_get_constraintdef(oid), '\\s', '', 'g'), '[()]', '', 'g')) LIKE '%$fragment%'" \
            | tr -d '\r' | tr -d '[:space:]')"
        [ "$present" = "1" ] || structural_failure "check constraint $constraint is missing or weaker than expected"
    done <<'EOF'
exercises|ck_exercises_ownership|user_idisnull
exercise_muscle_groups|ck_exercise_muscle_groups_role|secondary
workout_programs|ck_workout_programs_status|archived
workout_programs|ck_workout_programs_duration|duration_weeks<=104
program_weeks|ck_program_weeks_number|week_number<=104
program_weeks|ck_program_weeks_type|custom
template_exercises|ck_template_exercises_rest|rest_seconds<=3600
template_exercise_sets|ck_template_exercise_sets_type|failure
template_exercise_sets|ck_template_exercise_sets_reps|target_reps_max<=100
template_exercise_sets|ck_template_exercise_sets_rep_range|target_reps_min<=target_reps_max
template_exercise_sets|ck_template_exercise_sets_weight|target_weight<=1000
template_exercise_sets|ck_template_exercise_sets_rir|target_rir<=10
template_exercise_sets|ck_template_exercise_sets_rpe|target_rpe<=10
template_exercise_sets|ck_template_exercise_sets_rest|rest_seconds<=3600
program_schedule_entries|ck_program_schedule_day|day_of_week<=7
schedule_entry_exercises|ck_schedule_entry_exercises_rest|rest_seconds<=3600
schedule_entry_sets|ck_schedule_entry_sets_type|failure
schedule_entry_sets|ck_schedule_entry_sets_reps|target_reps_max<=100
schedule_entry_sets|ck_schedule_entry_sets_rep_range|target_reps_min<=target_reps_max
schedule_entry_sets|ck_schedule_entry_sets_weight|target_weight<=1000
schedule_entry_sets|ck_schedule_entry_sets_rir|target_rir<=10
schedule_entry_sets|ck_schedule_entry_sets_rpe|target_rpe<=10
schedule_entry_sets|ck_schedule_entry_sets_rest|rest_seconds<=3600
EOF

    while IFS='|' read -r table index columns unique predicate; do
        [ -n "$table" ] || continue
        unique_clause="i.indisunique = false"
        if [ "$unique" = "1" ]; then unique_clause="i.indisunique = true"; fi
        predicate_clause=""
        if [ "$predicate" != "-" ]; then
            predicate_clause="AND lower(regexp_replace(regexp_replace(pg_get_indexdef(i.indexrelid), '\\s', '', 'g'), '[()]', '', 'g')) LIKE '%where%status=%' AND lower(regexp_replace(regexp_replace(pg_get_indexdef(i.indexrelid), '\\s', '', 'g'), '[()]', '', 'g')) NOT LIKE '%draft%' AND lower(regexp_replace(regexp_replace(pg_get_indexdef(i.indexrelid), '\\s', '', 'g'), '[()]', '', 'g')) NOT LIKE '%inactive%'"
        fi
        present="$(psql --dbname="$target" --tuples-only --no-align \
            --command="SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_class t ON t.oid=i.indrelid WHERE t.relname='$table' AND c.relname='$index' AND $unique_clause AND lower(regexp_replace(pg_get_indexdef(i.indexrelid), '\\s', '', 'g')) LIKE '%($columns)%' $predicate_clause" \
            | tr -d '\r' | tr -d '[:space:]')"
        [ "$present" = "1" ] || structural_failure "index $index has the wrong columns, uniqueness or predicate"
    done <<'EOF'
exercises|ix_exercises_user_name|user_id,name|0|-
exercise_muscle_groups|uq_exercise_muscle_groups|exercise_id,muscle_group_id|1|-
workout_programs|uq_workout_programs_active_user|user_id|1|active
template_exercises|ix_template_exercises_template_order|template_id,sort_order|0|-
program_weeks|uq_program_weeks_number|program_id,week_number|1|-
template_exercise_sets|uq_template_exercise_sets_number|template_exercise_id,set_number|1|-
program_schedule_entries|uq_program_schedule_day|program_week_id,day_of_week|1|-
schedule_entry_exercises|ix_schedule_entry_exercises_entry_order|schedule_entry_id,sort_order|0|-
schedule_entry_exercises|uq_schedule_entry_exercises_source|schedule_entry_id,source_template_exercise_id|1|-
schedule_entry_sets|uq_schedule_entry_sets_number|schedule_entry_exercise_id,set_number|1|-
EOF
fi

if [ "${verify_session_integrity:-no}" = yes ]; then
    session_failure() {
        echo "Restore verification failed for $head: structural check failed: $1" >&2
        exit 1
    }

    while IFS='|' read -r table column data_type nullable max_len; do
        [ -n "$table" ] || continue
        length_clause="AND character_maximum_length IS NULL"
        if [ "$max_len" != "-" ]; then
            length_clause="AND character_maximum_length = $max_len"
        fi
        present="$(psql --dbname="$target" --tuples-only --no-align \
            --command="SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='$table' AND column_name='$column' AND data_type='$data_type' AND is_nullable='$nullable' $length_clause" \
            | tr -d '\r' | tr -d '[:space:]')"
        [ "$present" = "1" ] || session_failure "column $table.$column has the wrong type or nullability"
    done <<'EOF'
workout_sessions|user_id|integer|NO|-
workout_sessions|status|character varying|NO|16
workout_sessions|started_at|timestamp with time zone|NO|-
workout_sessions|client_id|character varying|YES|36
workout_sessions|client_fingerprint|character varying|YES|64
workout_session_exercises|session_id|integer|NO|-
workout_session_exercises|status|character varying|NO|16
workout_session_exercises|operation_key|character varying|YES|64
workout_session_exercises|operation_fingerprint|character varying|YES|64
workout_session_sets|session_exercise_id|integer|NO|-
workout_session_sets|actual_reps|integer|YES|-
workout_session_sets|completed|boolean|NO|-
workout_session_sets|operation_key|character varying|YES|64
workout_session_sets|operation_fingerprint|character varying|YES|64
EOF

    for table in workout_sessions workout_session_exercises workout_session_sets; do
        present="$(psql --dbname="$target" --tuples-only --no-align \
            --command="SELECT count(*) FROM pg_constraint WHERE contype='p' AND conrelid='public.$table'::regclass AND pg_get_constraintdef(oid) = 'PRIMARY KEY (id)'" \
            | tr -d '\r' | tr -d '[:space:]')"
        [ "$present" = "1" ] || session_failure "table $table does not have PRIMARY KEY (id)"
    done

    while IFS='|' read -r child column parent action; do
        [ -n "$child" ] || continue
        present="$(psql --dbname="$target" --tuples-only --no-align \
            --command="SELECT count(*) FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey) JOIN pg_class p ON p.oid=c.confrelid WHERE c.contype='f' AND c.conrelid='public.$child'::regclass AND a.attname='$column' AND p.relname='$parent' AND c.confdeltype='$action'" \
            | tr -d '\r' | tr -d '[:space:]')"
        [ "$present" = "1" ] || session_failure "foreign key $child.$column -> $parent has the wrong ON DELETE action"
    done <<'EOF'
workout_sessions|user_id|users|c
workout_sessions|program_id|workout_programs|n
workout_sessions|program_week_id|program_weeks|n
workout_sessions|template_id|workout_templates|n
workout_session_exercises|session_id|workout_sessions|c
workout_session_exercises|source_exercise_id|exercises|n
workout_session_sets|session_exercise_id|workout_session_exercises|c
EOF

    while IFS='|' read -r table constraint fragment; do
        [ -n "$table" ] || continue
        present="$(psql --dbname="$target" --tuples-only --no-align \
            --command="SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='public.$table'::regclass AND conname='$constraint' AND lower(regexp_replace(regexp_replace(pg_get_constraintdef(oid), '\\s', '', 'g'), '[()]', '', 'g')) LIKE '%$fragment%'" \
            | tr -d '\r' | tr -d '[:space:]')"
        [ "$present" = "1" ] || session_failure "check constraint $constraint is missing or weaker than expected"
    done <<'EOF'
workout_sessions|ck_workout_sessions_status|abandoned
workout_sessions|ck_workout_sessions_duration|duration_seconds>=0
workout_session_exercises|ck_workout_session_exercises_status|skipped
workout_session_sets|ck_workout_session_sets_type|failure
workout_session_sets|ck_session_sets_actual_reps|actual_reps<=100
workout_session_sets|ck_session_sets_actual_weight|actual_weight<=1000
workout_session_sets|ck_session_sets_actual_rir|actual_rir<=10
workout_session_sets|ck_session_sets_actual_rpe|actual_rpe<=10
workout_session_sets|ck_session_sets_completed_reps|notcompletedoractual_repsisnotnull
EOF

    while IFS='|' read -r table index columns unique predicate; do
        [ -n "$table" ] || continue
        unique_clause="i.indisunique = false"
        if [ "$unique" = "1" ]; then unique_clause="i.indisunique = true"; fi
        predicate_clause=""
        if [ "$predicate" != "-" ]; then
            predicate_clause="AND regexp_replace(regexp_replace(lower(coalesce(substring(pg_get_indexdef(i.indexrelid) FROM '(?i)\\mwhere\\s+(.*)\$'), '')), '::(?:double\\s+precision|character\\s+varying|timestamp\\s+with(?:out)?\\s+time\\s+zone|[a-z_]+)(?:\\[\\])?', '', 'g'), '[\\s()\"]', '', 'g') = 'status=''in_progress'''"
        fi
        present="$(psql --dbname="$target" --tuples-only --no-align \
            --command="SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_class t ON t.oid=i.indrelid WHERE t.relname='$table' AND c.relname='$index' AND $unique_clause AND lower(regexp_replace(pg_get_indexdef(i.indexrelid), '\\s', '', 'g')) LIKE '%($columns)%' $predicate_clause" \
            | tr -d '\r' | tr -d '[:space:]')"
        [ "$present" = "1" ] || session_failure "index $index has the wrong columns, uniqueness or predicate"
    done <<'EOF'
workout_sessions|uq_workout_sessions_user_client|user_id,client_id|1|-
workout_sessions|uq_workout_sessions_active_user|user_id|1|active
workout_session_exercises|uq_workout_session_exercises_operation|session_id,operation_key|1|-
workout_session_sets|uq_workout_session_sets_number|session_exercise_id,set_number|1|-
workout_session_sets|uq_workout_session_sets_operation|session_exercise_id,operation_key|1|-
EOF
fi

echo "Restored into '$target' (Alembic head: $head)."
echo "Source database was not modified. Verify the data, then perform the documented manual switch."
