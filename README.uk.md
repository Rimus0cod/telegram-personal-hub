# Personal Hub

[Русский](README.md) · [English](README.en.md) · **Українська**

Трекер тренувань, харчування та денної активності для **Telegram Mini App** і **Android**. Обидва клієнти працюють зі спільним акаунтом та єдиною базою; Telegram-бот відкриває Mini App і підтверджує вхід на Android.

## Розділи

| Вкладка    | Можливості                                                                |
| ---------- | ------------------------------------------------------------------------- |
| Сьогодні   | КБЖВ, тренування дня, вода, вага, кроки Health Connect (Android 14+)      |
| Тренування | Вправи, шаблони, програми, таймер відпочинку, офлайн-підходи, історія     |
| Харчування | Щоденник, каталог, штрихкоди, рецепти, цілі КБЖВ, голос (Whisper/Gemini)  |
| Прогрес    | Графіки ваги, води та тренувального обсягу                                |
| Профіль    | Теми, мови (RU/EN/UK), планувальник, Markdown-щоденник, оновлення APK     |

Основні вкладки перемикаються через нижню панель і горизонтальним свайпом. Записи води та денна ціль синхронізуються між Mini App і Android; кроки Health Connect зберігаються локально на пристрої. Стартові орієнтири (2200 мл води, 8000 кроків) налаштовуються в інтерфейсі та не є медичними рекомендаціями.

## Архітектура

```mermaid
flowchart LR
  Clients["Telegram Mini App / Android APK"] --> Nginx["Nginx"]
  Nginx --> Backend["FastAPI (/api/v1)"]
  Bot["aiogram Bot"] --> Backend
  Backend --> DB["PostgreSQL 16"]
  Backend --> Redis["Redis 7"]
  Backend --> STT["faster-whisper"]
  Backend -. "опціонально" .-> Gemini["Google Gemini API"]
```

| Компонент | Папка       | Стек                                                |
| --------- | ----------- | --------------------------------------------------- |
| Backend   | `backend/`  | FastAPI, SQLAlchemy 2, Alembic, PostgreSQL 16, Redis |
| Frontend  | `frontend/` | React 18, TypeScript, Vite, Capacitor 7, Nginx      |
| Bot       | `bot/`      | aiogram (Mini App, вхід Android через PKCE)         |
| STT       | `stt/`      | faster-whisper (опціонально Gemini API)             |

## Android APK

- **Preview-збірка:** відкрийте успішний запуск гілки `main` у [GitHub Actions](https://github.com/Rimus0cod/telegram-personal-hub/actions/workflows/ci.yml) і завантажте артефакт **Personal-Hub-Preview** (`app-preview.apk`). У Preview окремий `applicationId`, але після входу через Telegram використовуються справжні дані акаунта.
- **Оновлення встановленого застосунку:** через **Профіль → Оновлення**. Деталі збірки та підпису — у [docs/ANDROID.md](docs/ANDROID.md).

## Локальний запуск

### Docker Compose

1. Скопіюйте `.env.example` у `.env` і задайте `BOT_TOKEN`, `POSTGRES_PASSWORD`, `WEBAPP_URL` та явний `COMPOSE_PROJECT_NAME`.
2. Запустіть стек:

   ```bash
   docker compose up --build
   ```

   Сервіс `migrate` застосовує `alembic upgrade head` до старту `backend`. Якщо міграція завершиться з помилкою, `backend` не запуститься.

3. Відкрийте `http://localhost:8080` для перевірки оболонки або запустіть із Cloudflare Tunnel (`CLOUDFLARE_TUNNEL_TOKEN` + публічний `WEBAPP_URL`):

   ```bash
   docker compose --profile tunnel up --build -d
   ```

<details>
<summary>Запуск сервісів без Docker (Backend / Frontend / Bot)</summary>

**Backend:**
```bash
cd backend
python -m venv .venv
pip install -r requirements-dev.txt
alembic upgrade head
uvicorn app.main:app --reload
```
Змінні середовища: `DATABASE_URL`, `BOT_TOKEN`, опціонально `REDIS_URL`, `STT_URL`, `VOICE_GEMINI_ENABLED`, `VOICE_GEMINI_API_KEY`.

**Frontend:**
```bash
cd frontend
npm ci
npm run dev
```
Для окремого локального backend задайте `VITE_API_URL`.

**Bot:**
```bash
cd bot
pip install -r requirements.txt
python main.py  # потрібні BOT_TOKEN і WEBAPP_URL
```

</details>

## Тестування та CI

```bash
cd backend && python -m pytest
cd frontend && npm run build && npm test
```

У [GitHub Actions](.github/workflows/ci.yml) на кожен push у `main`, pull request і ручний запуск виконуються 3 паралельні джоби:

- `frontend` — збірка TypeScript + Vite, unit-тести Vitest, `npm audit --audit-level=high --omit=dev`
- `android` — unit-тести Gradle, збірка Preview APK, перевірка підпису та `applicationId`
- `backend` — `py_compile` для `bot/` і `stt/`, pytest проти SQLite, PostgreSQL 16 і Redis 7, перевірка `pg_dump` / `pg_restore`

## Документація

- Система та API: [ARCHITECTURE.md](docs/ARCHITECTURE.md), [API.md](docs/API.md), [VOICE_BENCHMARK.md](docs/VOICE_BENCHMARK.md)
- Розгортання та БД: [DEPLOYMENT.md](docs/DEPLOYMENT.md), [MIGRATIONS.md](docs/MIGRATIONS.md), [BACKUP_RESTORE.md](docs/BACKUP_RESTORE.md)
- Android і каталог продуктів: [ANDROID.md](docs/ANDROID.md), [CATALOG.md](docs/CATALOG.md)
- Плани та рішення: [ROADMAP.md](docs/ROADMAP.md), [PLATFORM_DECISION.md](docs/PLATFORM_DECISION.md), [ROADMAP_MATRIX.md](docs/ROADMAP_MATRIX.md)
