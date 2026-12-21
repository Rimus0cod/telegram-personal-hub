# Architecture

Personal Hub has two clients sharing one React application and one FastAPI backend. Android packages local Vite assets with Capacitor. Telegram loads the web build from Nginx. The aiogram bot opens the Mini App and handles mobile login approvals. PostgreSQL stores application data, Redis serves rate limiting and a one-shot Alembic service owns schema changes.

## Identity and request paths

- Telegram → `frontend/src/api/client.ts` → Nginx → FastAPI. The server verifies the original initData signature and age.
- Android → `api/mobileAuth.ts` → mobile challenge → Telegram bot confirmation → PKCE exchange. The bot signs the decision. The Android client uses Bearer tokens, rotation and Keystore-backed storage. Existing sessions can refresh without opening the bot. New logins require it.
- `backend/app/dependencies/auth.py` resolves both paths to the same user. Private reads and writes must be scoped by that identity. See [API](API.md).

## Client boundaries

| Ownership | Entry point under frontend/src |
| --- | --- |
| Navigation, authentication, query coordination and journal | App.tsx |
| Summary, weight and progress | Fitness.tsx |
| Exercise library, programs and sessions | workout/WorkoutHome.tsx |
| Local drafts, hydration, retry queue and rest deadline | workout/gym/ |
| Food diary, catalog, recipes and favorites | Nutrition.tsx and NutritionExtras.tsx |
| Calendar and sanitized Markdown | Planner.tsx and NoteMarkdown.tsx |
| Device integrations | native/ and ../android/app/src/main/java/ |

The shell loads training code eagerly so a network interruption after startup cannot prevent importing the gym screen. Nutrition, Planner and Markdown load on demand. The shell imports their main styles up front. A missing chunk after a web deployment shows a reload action inside the affected view. Android packages all chunks locally.

React Query manages server state. Gym drafts are separate from the request cache. Timer reconciliation must wait until drafts are hydrated. A pending draft can override an older server response. Sync must respect account changes, rate limiting and retries. A draft on one device does not imply delivery to the server.

## Operations and trade-offs

Keep the API, database and bot separately runnable. The current workload does not require a second API or native rewrite. App.tsx still owns journal editing and navigation. Extract the editor when changing that workflow, with coverage for unsaved text and Android Back. The largest remaining startup cost is the shared bundle including workout code. Measure on a phone before splitting it further.

The web build uses a same-origin proxy in production. Vite requires VITE_API_URL when the API is on another origin. Android release files live outside the database. See [Android](ANDROID.md), [deployment](DEPLOYMENT.md), [schema changes](MIGRATIONS.md) and [recovery](BACKUP_RESTORE.md).

## Catalog and barcode flow

External barcode lookup is a preview only. After the user confirms a product, the frontend writes it to the shared `community_foods` table through the authenticated API. Reopening the app loads `catalog_foods` plus `community_foods` from `/api/v1/nutrition/catalog-items`, so the product remains searchable without rescanning. Repeated scans update the same user's row; another user's barcode is `409`. The response omits `submitted_by` and all user identifiers.

Search is server-side and PostgreSQL-only. `/api/v1/nutrition/catalog/search` normalizes the query, adds Russian/Ukrainian transliteration variants, matches rows in the derived `food_search_terms` index (plus normalized community names), ranks exact barcode/name/translation/alias/prefix/partial/transliteration in that order and returns the same catalog payload. The requested language only adds a ranking bonus and changes display names; it never filters. The Mini App falls back to its local matcher only when the request fails, the user is offline, or the server returns no matches (the local matcher still handles word stems such as `картошку`). `search reindex` rebuilds the derived index after translation changes.

Curated imports are separate from runtime. `backend/tools/catalog_import.py` validates reviewed JSON, checks the `food_sources` licence registry, detects duplicates against canonical/translated/community names and barcodes, reports similar names for manual review, supports dry-run and idempotent commit, and never runs in a request. Prepared meals carry real composition: `recipe_ingredients` links each ingredient food with grams, edible portion and raw/cooked state, while `recipe_details` records cooked yield and quality. `tools/recipes.py` calculates per-100-g nutrients from the referenced ingredient profiles and rejects implausible yields or incomplete ingredients; ingredient values are snapshotted for provenance. Provider-specific adapters live in `backend/tools/catalog_sources/`; `usda.py` reads official FoodData Central bulk downloads, maps documented nutrient IDs with explicit unit conversion, keeps `fdcId`/release provenance and refuses Branded Foods until a separate review. Nutrition never calls USDA: every lookup reads PostgreSQL. FatSecret is used only for temporary previews because its Terms of Use allow indefinite storage only for identifiers; names and nutrition values require written custom-storage permission. The approved pilot is generated from our own data and USDA CC0 values. See `docs/CATALOG.md`.

## Voice and text nutrition

The authenticated `/api/v1/nutrition/voice-parse` endpoint accepts one raw audio clip up to 1,500,000 bytes. The client stops at 25 seconds. `lang` selects catalog display names. `speech_lang=auto|uk|ru|en` hints the spoken language independently of the display. Older clients retain the `lang` hint for Whisper. Typed input and corrected transcripts use `/parse-text` locally. Both paths search the shared multilingual catalog, personal foods and recent meals scoped to the signed-in user. Only confirmation writes to the diary.

The default is local Whisper. To offer optional Google Gemini 3.1 Flash-Lite, use a paid project and check [Google's eligibility and data terms](https://ai.google.dev/gemini-api/terms), including audience age and region. Compose reads an optional backend-only file at `$HOME/.config/telegram-personal-hub/voice.env` (override with `VOICE_ENV_FILE`). Keep it outside the project with mode 0600. Set `VOICE_GEMINI_ENABLED=1` and `VOICE_GEMINI_API_KEY` there, or supply those process variables directly to Uvicorn. Recreate the backend after changes. Remove the file or set the flag to 0 to disable. Never put the key in a Vite variable.

`GET /api/v1/nutrition/voice-options` returns availability. Only explicit, per-recording `cloud=true` sends audio with fixed extraction instructions to Google. The service accepts structured food mentions and water, then computes nutrients locally. Redis allows a burst of 30 cloud requests per account, refilling 30 per hour. If the budget is exhausted, configured Redis is unreachable, the provider fails, or the output is invalid, the same clip goes to Whisper. The response reports `provider` as `gemini` or `whisper`. Configure billing controls in Google Cloud separately. See the [synthetic benchmark](VOICE_BENCHMARK.md) for measured accuracy and limitations.

## Failure handling

The health endpoint checks database connectivity. Camera and OCR are optional, with manual entry available. External food data can be unavailable. Health Connect and widgets are Android integrations, and steps are read locally. Focus endpoints remain for compatibility. Weather and Open-Meteo are no longer in the active request path.
