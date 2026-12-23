# HTTP API

The route table below uses full paths. Detailed examples further down omit /api/v1. The FastAPI container provides /docs and /openapi.json directly.

Private routes accept `Authorization: tma <initData>` or `Authorization: Bearer <access_token>`. The server verifies Telegram signature and age or resolves a mobile session. Both map to the same account. Private routers use per-user rate limiting. Handle 429 with Retry-After.

Mobile bootstrap endpoints under /api/v1/auth/mobile use their own challenge, bot signature, proof or refresh-token checks. Start a challenge, open Telegram for approval, poll status and exchange with the original verifier. Approve is a bot operation. Logout requires authentication. Never log credentials, challenge material or raw headers.

Android latest returns code, version, size and sha256. The APK route accepts only the current digest. A 404 during download can indicate a newer release. Refresh metadata before retrying. A missing or invalid release returns 503.

## Route index

Regenerate with `python -m tools.api_index` from backend. The CI test compares the table with FastAPI.

<!-- routes -->
| Path | Methods |
| --- | --- |
| `/api/v1/android/apk/{digest}` | GET |
| `/api/v1/android/latest` | GET |
| `/api/v1/auth/me` | GET |
| `/api/v1/auth/mobile/approve` | POST |
| `/api/v1/auth/mobile/exchange` | POST |
| `/api/v1/auth/mobile/logout` | POST |
| `/api/v1/auth/mobile/refresh` | POST |
| `/api/v1/auth/mobile/start` | POST |
| `/api/v1/auth/mobile/status/{challenge_id}` | GET |
| `/api/v1/auth/preferences` | PATCH |
| `/api/v1/auth/reminder` | PATCH |
| `/api/v1/auth/tma/session` | POST |
| `/api/v1/bot/admin/pro` | POST |
| `/api/v1/bot/admin/stats` | POST |
| `/api/v1/bot/billing/activate-pro` | POST |
| `/api/v1/focus/sessions` | GET, POST |
| `/api/v1/focus/stats` | GET |
| `/api/v1/notes` | GET, POST |
| `/api/v1/notes/{note_id}` | DELETE, GET, PATCH |
| `/api/v1/nutrition` | GET, POST |
| `/api/v1/nutrition/bot/log` | POST |
| `/api/v1/nutrition/bot/parse` | POST |
| `/api/v1/nutrition/bot/reminders/due` | POST |
| `/api/v1/nutrition/catalog` | POST |
| `/api/v1/nutrition/catalog-items` | GET |
| `/api/v1/nutrition/catalog-search` | GET |
| `/api/v1/nutrition/catalog/search` | GET |
| `/api/v1/nutrition/catalog/{barcode}` | GET |
| `/api/v1/nutrition/copy-day` | POST |
| `/api/v1/nutrition/favorites` | GET, PUT |
| `/api/v1/nutrition/favorites/{favorite_id}` | DELETE |
| `/api/v1/nutrition/food-sources` | GET |
| `/api/v1/nutrition/parse-text` | POST |
| `/api/v1/nutrition/personal-foods` | GET, POST |
| `/api/v1/nutrition/personal-foods/{personal_food_id}` | DELETE, PATCH |
| `/api/v1/nutrition/photo-parse` | POST |
| `/api/v1/nutrition/recipes` | GET, POST |
| `/api/v1/nutrition/recipes/{recipe_id}` | DELETE |
| `/api/v1/nutrition/voice-options` | GET |
| `/api/v1/nutrition/voice-parse` | POST |
| `/api/v1/nutrition/{meal_id}` | DELETE, PATCH |
| `/api/v1/planner/days` | GET |
| `/api/v1/planner/days/{day}` | GET, PUT |
| `/api/v1/progress/nutrition` | GET |
| `/api/v1/progress/streak` | GET |
| `/api/v1/progress/training` | GET |
| `/api/v1/progress/water` | GET |
| `/api/v1/progress/water/{day}` | PUT |
| `/api/v1/progress/water/{day}/add` | POST |
| `/api/v1/progress/weight` | GET |
| `/api/v1/progress/weight/{day}` | PUT |
| `/api/v1/tasks` | GET, POST |
| `/api/v1/tasks/{task_id}` | DELETE, GET, PATCH |
| `/api/v1/workouts/exercises` | GET, POST |
| `/api/v1/workouts/exercises/{exercise_id}` | DELETE, GET, PATCH |
| `/api/v1/workouts/exercises/{exercise_id}/history` | GET |
| `/api/v1/workouts/exercises/{exercise_id}/previous` | GET |
| `/api/v1/workouts/muscle-groups` | GET |
| `/api/v1/workouts/programs` | GET, POST |
| `/api/v1/workouts/programs/{program_id}` | DELETE, GET, PATCH |
| `/api/v1/workouts/programs/{program_id}/activate` | POST |
| `/api/v1/workouts/programs/{program_id}/archive` | POST |
| `/api/v1/workouts/programs/{program_id}/schedule` | GET |
| `/api/v1/workouts/programs/{program_id}/weeks` | POST |
| `/api/v1/workouts/programs/{program_id}/weeks/{week_id}` | DELETE, PATCH |
| `/api/v1/workouts/programs/{program_id}/weeks/{week_id}/copy` | POST |
| `/api/v1/workouts/programs/{program_id}/weeks/{week_id}/schedule` | PUT |
| `/api/v1/workouts/programs/{program_id}/weeks/{week_id}/schedule/{entry_id}` | GET, PATCH |
| `/api/v1/workouts/programs/{program_id}/weeks/{week_id}/schedule/{entry_id}/exercises` | POST |
| `/api/v1/workouts/programs/{program_id}/weeks/{week_id}/schedule/{entry_id}/exercises/{exercise_id}` | DELETE, PATCH |
| `/api/v1/workouts/programs/{program_id}/weeks/{week_id}/schedule/{entry_id}/exercises/{exercise_id}/sets` | POST |
| `/api/v1/workouts/programs/{program_id}/weeks/{week_id}/schedule/{entry_id}/exercises/{exercise_id}/sets/{set_id}` | DELETE, PATCH |
| `/api/v1/workouts/sessions` | GET, POST |
| `/api/v1/workouts/sessions/active` | GET |
| `/api/v1/workouts/sessions/from-schedule/{program_id}/weeks/{week_id}/schedule/{entry_id}` | POST |
| `/api/v1/workouts/sessions/from-template/{template_id}` | POST |
| `/api/v1/workouts/sessions/summary` | GET |
| `/api/v1/workouts/sessions/{session_id}` | GET, PATCH |
| `/api/v1/workouts/sessions/{session_id}/abandon` | POST |
| `/api/v1/workouts/sessions/{session_id}/exercises` | POST |
| `/api/v1/workouts/sessions/{session_id}/exercises/reorder` | POST |
| `/api/v1/workouts/sessions/{session_id}/exercises/{exercise_id}` | DELETE, PATCH |
| `/api/v1/workouts/sessions/{session_id}/exercises/{exercise_id}/sets` | POST |
| `/api/v1/workouts/sessions/{session_id}/finish` | POST |
| `/api/v1/workouts/sessions/{session_id}/previous-results` | GET |
| `/api/v1/workouts/sessions/{session_id}/sets/{set_id}` | DELETE, PATCH |
| `/api/v1/workouts/sessions/{session_id}/sets/{set_id}/complete` | POST |
| `/api/v1/workouts/sessions/{session_id}/sets/{set_id}/uncomplete` | POST |
| `/api/v1/workouts/templates` | GET, POST |
| `/api/v1/workouts/templates/{template_id}` | DELETE, GET, PATCH |
| `/api/v1/workouts/templates/{template_id}/exercises` | POST |
| `/api/v1/workouts/templates/{template_id}/exercises/{exercise_id}` | DELETE, PATCH |
| `/api/v1/workouts/templates/{template_id}/exercises/{exercise_id}/sets` | POST |
| `/api/v1/workouts/templates/{template_id}/exercises/{exercise_id}/sets/{set_id}` | DELETE, PATCH |
| `/health` | GET |
<!-- /routes -->

## Auth

| Method | Route | Request / response |
|---|---|---|
| GET | `/auth/me` | Returns the current user: `id`, `telegram_id`, `username`, `first_name`, `last_name`, and calorie/protein/carbs/fat targets. |
| PATCH | `/auth/preferences` | Body: `calorie_target` (500–10000), `protein_target` (0–1000, default 120), `carbs_target` (0–1500, default 250), `fat_target` (0–500, default 70). Returns the updated targets. |

## Notes

| Method | Route | Request / response |
|---|---|---|
| GET | `/notes?q=...` | Lists the current user's notes, newest update first. `q` searches title/content. |
| POST | `/notes` | Body: `title` (1–200), `content` (0–20000, default empty). Returns `201` and the created note. |
| GET | `/notes/{note_id}` | Returns one owned note or `404`. |
| PATCH | `/notes/{note_id}` | Optional `title` and `content`. Omitted fields are unchanged; explicit `null` is `422`. Returns the updated note. |
| DELETE | `/notes/{note_id}` | Deletes an owned note; `204` or `404`. |

## Tasks

| Method | Route | Request / response |
|---|---|---|
| GET | `/tasks?status=...&sort=...` | Lists the current user's tasks. `status` is `all`, `active`, or `completed`; `sort` is `created` or `due`. `sort=due` orders by due date, with null dates last. |
| POST | `/tasks` | Body: `title` (1–200), `description` (0–10000), `completed` (default false), `priority` (`low`, `medium`, `high`; default `medium`), `due_date` (optional datetime). Returns `201`. |
| GET | `/tasks/{task_id}` | Returns one owned task or `404`. |
| PATCH | `/tasks/{task_id}` | Optional fields; `due_date: null` clears the due date. Explicit null for title/description/completed/priority is `422`. Invalid priority is `422`. |
| DELETE | `/tasks/{task_id}` | Deletes an owned task; `204` or `404`. |

## Focus (legacy API)

| Method | Route | Request / response |
|---|---|---|
| POST | `/focus/sessions` | Body: `duration` (1–180 minutes), `mode` (`focus`, `short_break`, `long_break`), `completed` (default true), `started_at` (timezone-aware datetime), `finished_at` (optional timezone-aware datetime), `client_id` (optional UUID). Returns `201` and the session. |
| GET | `/focus/sessions?limit=50` | Recent sessions for the user; `limit` is 1–100. |
| GET | `/focus/stats` | Completed focus-session count, total focus minutes, and recent history. |

Session creation is idempotent when `client_id` is supplied. Reusing the same key with the same payload returns the existing session; reusing it with a different payload returns `409`. New sessions with invalid modes, missing timezones, timestamps older than seven days, future timestamps beyond tolerance, intervals over 24 hours, or inconsistent durations return `422`; an already stored session can still be replayed with its original `client_id`. Legacy requests without `client_id` remain supported.

## Nutrition

| Method | Route | Request / response |
|---|---|---|
| GET | `/nutrition?from=YYYY-MM-DD&to=YYYY-MM-DD` | Lists meals in the date range, ordered by creation time. The range must be 1–14 days and `to` must not be earlier than `from`; otherwise `400`. |
| POST | `/nutrition` | Body: `day`, `meal_type` (`breakfast`, `lunch`, `dinner`, `snack`), `name` (1–160), `calories` (0–20000), `protein`/`carbs`/`fat` (0–2000), `ingredients` (0–4000), `serving_grams` (1–10000). Returns `201`. |
| PATCH | `/nutrition/{meal_id}` | Body: `serving_grams` (1–10000). Recalculates calories and macros from the stored base values. Returns the updated meal or `404`. |
| DELETE | `/nutrition/{meal_id}` | Deletes an owned meal; `204` or `404`. |
| POST | `/nutrition/copy-day` | Body: `source_day`, `target_day`. Copies all meals to the target day and returns `{"copied": n, "day": "..."}`. Same day is `400`; an empty source day is `404`. |
| GET | `/nutrition/recipes` | Lists the current user's saved recipes. |
| POST | `/nutrition/recipes` | Body: `name` (1–160), `meal_type`, `ingredients` (1–100 items). Upserts by user and name; returns `201`. |
| DELETE | `/nutrition/recipes/{recipe_id}` | Deletes an owned recipe; `204` or `404`. |
| GET | `/nutrition/catalog/{barcode}` | Looks up 8–14 digits in community catalog, canonical `food_barcodes`, then Open Food Facts. Weighted EAN-13 prefix matching is supported. Returns `found` plus `product`/`source`; invalid barcode is `422`, provider failure is `502`. This lookup does not persist an external result. |
| POST | `/nutrition/catalog` | Body: `barcode` (8–14 digits), `name`, `brand`, `kcal`, `protein`, `carbs`, `fat`. Persists a confirmed barcode product in the shared catalog. Adds or updates the current user's entry; another user's duplicate is `409`. Returns `201`. |
| GET | `/nutrition/catalog-items?lang=ru&limit=1000` | Returns canonical `catalog_foods` plus shared `community_foods`. Items include `type`, `translations`, `aliases`, `search_terms`, `nutrients` (nullable optional values), `servings`, `barcode`, preparation state, approximate flag, source and review status. `display_language` states which language the returned `name` actually uses after fallback (`und` for a canonical name without a translation). `submitted_by` and other user identifiers are never returned. `lang` must be a language tag of 2–16 characters; it is lowercased (underscores become dashes) and region tags fall back to their primary subtag, so `ru-RU` resolves `ru`. A malformed tag is `422`. `limit` is 1–2000. |
| GET | `/nutrition/food-sources` | Returns the source/licence registry: license, attribution, storage/translation/redistribution permissions and approval status. No provider credentials are included. |
| GET | `/nutrition/catalog/search?q=potato&lang=ru&limit=50` | Ranked multilingual search over the PostgreSQL catalog. Matches canonical names, approved translations, aliases and generated transliterations; exact barcode matches come first. `lang` is a ranking preference, never a filter, so a Russian query finds an English canonical record and vice versa. Each item reports `display_language` for its returned name. `q` is 1–80 characters, `limit` 1–200. Returns `{items, count, language, query}`; `submitted_by` is never exposed. |
| GET | `/nutrition/catalog-search?q=...` | Searches Open Food Facts; `q` length 2–80. Provider failure is `502`. |

## Health

| Method | Route | Request / response |
|---|---|---|
| GET | `/health` | Unauthenticated. Executes `SELECT 1` against the configured database. Returns `200 {"status":"ok"}` when healthy or `503 {"detail":"Database unavailable"}` without exposing driver details. |

## Common errors

- `401`: missing, invalid, tampered, or expired Telegram `initData` or mobile session.
- `404`: missing or unowned resource.
- `409`: conflicting Focus `client_id` or duplicate community barcode.
- `422`: invalid request body, enum, timestamp or barcode.
- `429`: rate limit exceeded; inspect `Retry-After` and `RateLimit-*` headers.
- `502`: Open Food Facts provider failure.
- `503`: database unavailable, missing bot configuration, or fail-closed external endpoint without Redis.
