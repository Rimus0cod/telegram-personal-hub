# Personal Hub

**Русский** · [English](README.en.md) · [Українська](README.uk.md)

Трекер тренировок, питания и дневной активности для **Telegram Mini App** и **Android**. Оба клиента работают с общим аккаунтом и единой базой; Telegram-бот открывает Mini App и подтверждает вход на Android.

## Разделы

| Вкладка    | Возможности                                                                 |
| ---------- | --------------------------------------------------------------------------- |
| Сегодня    | КБЖУ, тренировка дня, вода, вес, шаги Health Connect (Android 14+)          |
| Тренировки | Упражнения, шаблоны, программы, таймер отдыха, офлайн-подходы, история      |
| Питание    | Дневник, каталог, штрихкоды, рецепты, цели КБЖУ, голос (Whisper / Gemini)   |
| Прогресс   | Графики веса, воды и тренировочного объёма                                  |
| Профиль    | Темы, языки (RU/EN/UK), планировщик, Markdown-дневник, обновления APK       |

Основные вкладки переключаются по нижней панели и горизонтальным свайпом. Записи воды и дневная цель синхронизируются между Mini App и Android; шаги Health Connect хранятся локально на устройстве. Стартовые ориентиры (2200 мл воды, 8000 шагов) настраиваются в интерфейсе и не являются медицинскими рекомендациями.

## Архитектура

```mermaid
flowchart LR
  Clients["Telegram Mini App / Android APK"] --> Nginx["Nginx"]
  Nginx --> Backend["FastAPI (/api/v1)"]
  Bot["aiogram Bot"] --> Backend
  Backend --> DB["PostgreSQL 16"]
  Backend --> Redis["Redis 7"]
  Backend --> STT["faster-whisper"]
  Backend -. "опционально" .-> Gemini["Google Gemini API"]
```

| Компонент | Папка       | Стек                                                |
| --------- | ----------- | --------------------------------------------------- |
| Backend   | `backend/`  | FastAPI, SQLAlchemy 2, Alembic, PostgreSQL 16, Redis |
| Frontend  | `frontend/` | React 18, TypeScript, Vite, Capacitor 7, Nginx      |
| Bot       | `bot/`      | aiogram (Mini App, вход Android по PKCE)            |
| STT       | `stt/`      | faster-whisper (опционально Gemini API)             |

## Android APK

- **Preview-сборка:** откройте успешный запуск ветки `main` в [GitHub Actions](https://github.com/Rimus0cod/telegram-personal-hub/actions/workflows/ci.yml) и скачайте артефакт **Personal-Hub-Preview** (`app-preview.apk`). У Preview отдельный `applicationId`, но после входа через Telegram используются настоящие данные аккаунта.
- **Обновление установленного приложения:** через **Профиль → Обновления**. Подробности сборки и подписи — в [docs/ANDROID.md](docs/ANDROID.md).

## Локальный запуск

### Docker Compose

1. Скопируйте `.env.example` в `.env` и задайте `BOT_TOKEN`, `POSTGRES_PASSWORD`, `WEBAPP_URL` и явный `COMPOSE_PROJECT_NAME`.
2. Запустите стек:

   ```bash
   docker compose up --build
   ```

   Сервис `migrate` применяет `alembic upgrade head` до старта `backend`. Если миграция завершится с ошибкой, `backend` не запустится.

3. Откройте `http://localhost:8080` для проверки оболочки или запустите с Cloudflare Tunnel (`CLOUDFLARE_TUNNEL_TOKEN` + публичный `WEBAPP_URL`):

   ```bash
   docker compose --profile tunnel up --build -d
   ```

<details>
<summary>Запуск сервисов без Docker (Backend / Frontend / Bot)</summary>

**Backend:**
```bash
cd backend
python -m venv .venv
pip install -r requirements-dev.txt
alembic upgrade head
uvicorn app.main:app --reload
```
Переменные окружения: `DATABASE_URL`, `BOT_TOKEN`, опционально `REDIS_URL`, `STT_URL`, `VOICE_GEMINI_ENABLED`, `VOICE_GEMINI_API_KEY`.

**Frontend:**
```bash
cd frontend
npm ci
npm run dev
```
Для отдельного локального backend задайте `VITE_API_URL`.

**Bot:**
```bash
cd bot
pip install -r requirements.txt
python main.py  # требуются BOT_TOKEN и WEBAPP_URL
```

</details>

## Тестирование и CI

```bash
cd backend && python -m pytest
cd frontend && npm run build && npm test
```

В [GitHub Actions](.github/workflows/ci.yml) на каждый push в `main`, pull request и ручной запуск выполняются 3 параллельных джоба:

- `frontend` — сборка TypeScript + Vite, unit-тесты Vitest, `npm audit --audit-level=high --omit=dev`
- `android` — unit-тесты Gradle, сборка Preview APK, проверка подписи и `applicationId`
- `backend` — `py_compile` для `bot/` и `stt/`, pytest против SQLite, PostgreSQL 16 и Redis 7, проверка `pg_dump` / `pg_restore`

## Документация

- Система и API: [ARCHITECTURE.md](docs/ARCHITECTURE.md), [API.md](docs/API.md), [VOICE_BENCHMARK.md](docs/VOICE_BENCHMARK.md)
- Развёртывание и БД: [DEPLOYMENT.md](docs/DEPLOYMENT.md), [MIGRATIONS.md](docs/MIGRATIONS.md), [BACKUP_RESTORE.md](docs/BACKUP_RESTORE.md)
- Android и каталог продуктов: [ANDROID.md](docs/ANDROID.md), [CATALOG.md](docs/CATALOG.md)
- Планы и решения: [ROADMAP.md](docs/ROADMAP.md), [PLATFORM_DECISION.md](docs/PLATFORM_DECISION.md), [ROADMAP_MATRIX.md](docs/ROADMAP_MATRIX.md)
