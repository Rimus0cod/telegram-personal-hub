# Personal Hub

[Русский](README.md) · **English** · [Українська](README.uk.md)

Workout, nutrition, and daily activity tracker for **Telegram Mini App** and **Android**. Both clients share one account and a single database; the Telegram bot launches the Mini App and confirms Android sign-in.

## Screens

| Tab       | Features                                                               |
| --------- | ---------------------------------------------------------------------- |
| Today     | Calories & macros, daily workout, water, weight, Health Connect steps  |
| Workouts  | Exercises, templates, programs, rest timer, offline sets, history      |
| Nutrition | Food diary, catalog, barcodes, recipes, macros, voice (Whisper/Gemini) |
| Progress  | Weight, water, and workout volume trends                               |
| Profile   | Themes, languages (RU/EN/UK), planner, Markdown journal, APK updates   |

Top-level tabs can be switched via the bottom navigation bar or horizontal swipe gestures. Water logs and daily water goals sync across Mini App and Android; Health Connect steps stay local on the device. Default targets (2200 ml water, 8000 steps) are configurable UI defaults, not medical advice.

## Architecture

```mermaid
flowchart LR
  Clients["Telegram Mini App / Android APK"] --> Nginx["Nginx"]
  Nginx --> Backend["FastAPI (/api/v1)"]
  Bot["aiogram Bot"] --> Backend
  Backend --> DB["PostgreSQL 16"]
  Backend --> Redis["Redis 7"]
  Backend --> STT["faster-whisper"]
  Backend -. "optional" .-> Gemini["Google Gemini API"]
```

| Component | Directory   | Stack                                               |
| --------- | ----------- | --------------------------------------------------- |
| Backend   | `backend/`  | FastAPI, SQLAlchemy 2, Alembic, PostgreSQL 16, Redis |
| Frontend  | `frontend/` | React 18, TypeScript, Vite, Capacitor 7, Nginx      |
| Bot       | `bot/`      | aiogram (Mini App, Android PKCE sign-in)            |
| STT       | `stt/`      | faster-whisper (optional Gemini API)                |

## Android APK

- **Preview build:** open a passing `main` run in [GitHub Actions](https://github.com/Rimus0cod/telegram-personal-hub/actions/workflows/ci.yml) and download the **Personal-Hub-Preview** artifact (`app-preview.apk`). Preview installs alongside the main app with its own `applicationId` and connects to your real account after Telegram sign-in.
- **Updating an existing install:** use **Profile → Updates**. Build and signing details are documented in [docs/ANDROID.md](docs/ANDROID.md).

## Local Development

### Docker Compose

1. Copy `.env.example` to `.env` and set `BOT_TOKEN`, `POSTGRES_PASSWORD`, `WEBAPP_URL`, and an explicit `COMPOSE_PROJECT_NAME`.
2. Start the stack:

   ```bash
   docker compose up --build
   ```

   The one-shot `migrate` service runs `alembic upgrade head` before `backend` starts. If migration fails, `backend` does not start.

3. Open `http://localhost:8080` to inspect the shell, or expose it with Cloudflare Tunnel (`CLOUDFLARE_TUNNEL_TOKEN` + public `WEBAPP_URL`):

   ```bash
   docker compose --profile tunnel up --build -d
   ```

<details>
<summary>Running services locally without Docker (Backend / Frontend / Bot)</summary>

**Backend:**
```bash
cd backend
python -m venv .venv
pip install -r requirements-dev.txt
alembic upgrade head
uvicorn app.main:app --reload
```
Environment variables: `DATABASE_URL`, `BOT_TOKEN`, and optionally `REDIS_URL`, `STT_URL`, `VOICE_GEMINI_ENABLED`, `VOICE_GEMINI_API_KEY`.

**Frontend:**
```bash
cd frontend
npm ci
npm run dev
```
Set `VITE_API_URL` when running against a separate local backend origin.

**Bot:**
```bash
cd bot
pip install -r requirements.txt
python main.py  # requires BOT_TOKEN and WEBAPP_URL
```

</details>

## Testing & CI

```bash
cd backend && python -m pytest
cd frontend && npm run build && npm test
```

[GitHub Actions](.github/workflows/ci.yml) runs 3 parallel jobs on pushes to `main`, pull requests, and manual triggers:

- `frontend` — TypeScript + Vite build, Vitest unit tests, `npm audit --audit-level=high --omit=dev`
- `android` — Gradle unit tests, Preview APK assembly, signature and `applicationId` verification
- `backend` — `py_compile` for `bot/` and `stt/`, pytest against SQLite, PostgreSQL 16, and Redis 7, plus `pg_dump` / `pg_restore` verification

## Documentation

- System & API: [ARCHITECTURE.md](docs/ARCHITECTURE.md), [API.md](docs/API.md), [VOICE_BENCHMARK.md](docs/VOICE_BENCHMARK.md)
- Deployment & Database: [DEPLOYMENT.md](docs/DEPLOYMENT.md), [MIGRATIONS.md](docs/MIGRATIONS.md), [BACKUP_RESTORE.md](docs/BACKUP_RESTORE.md)
- Android & Food Catalog: [ANDROID.md](docs/ANDROID.md), [CATALOG.md](docs/CATALOG.md)
- Roadmap & Decisions: [ROADMAP.md](docs/ROADMAP.md), [PLATFORM_DECISION.md](docs/PLATFORM_DECISION.md), [ROADMAP_MATRIX.md](docs/ROADMAP_MATRIX.md)
