# Personal Hub

Личный трекер тренировок и питания для Android и Telegram Mini App. Оба клиента используют один аккаунт и общую базу. Бот открывает Mini App и подтверждает вход на Android.

| Раздел | Что внутри |
| --- | --- |
| Сегодня | КБЖУ и остаток калорий, тренировка, вода, шаги на Android и вес |
| Тренировки | Упражнения, шаблоны, расписание, подходы, таймер отдыха и история |
| Питание | Дневник, каталог, штрихкоды, голосовой ввод (Whisper и опциональный Gemini), вода, рецепты, избранное, цели КБЖУ и статистика |
| Прогресс | Динамика веса, воды и тренировок |
| Профиль | Цели, настройки, планировщик, дневник и инструменты Android |

На «Сегодня» нажмите +250 или +500 мл, «…» для своего объёма или стрелку для отмены последней порции. Значок настроек возле воды открывает цели дня. Стартовые значения 2200 мл и 8000 шагов можно изменить. Это настройки интерфейса, а не медицинские рекомендации.

Записи воды и дневная цель по воде сохраняются на сервере и синхронизируются между Mini App и Android (на «Сегодня», в «Питании» и «Прогрессе»). Цель по шагам и счётчик шагов из Health Connect (Android 14 и новее, после подключения в профиле) хранятся локально на телефоне.

## Как получить APK

В [GitHub Actions](https://github.com/Rimus0cod/telegram-personal-hub/actions/workflows/ci.yml) откройте успешную сборку ветки main и скачайте архив **Personal-Hub-Preview** из Artifacts. Распакуйте app-preview.apk. У Preview отдельная установка, но после входа через Telegram данные аккаунта настоящие.

Для обновления уже установленного Personal Hub используйте **Профиль → Обновления**. Ключ этой версии хранится у владельца. [Сборка и выпуск Android](docs/ANDROID.md).

## Документация

- [Устройство системы](docs/ARCHITECTURE.md), [API](docs/API.md) и [бенчмарк голосового ввода](docs/VOICE_BENCHMARK.md)
- [Развёртывание](docs/DEPLOYMENT.md), [миграции](docs/MIGRATIONS.md) и [восстановление](docs/BACKUP_RESTORE.md)
- [Каталог продуктов и импорт](docs/CATALOG.md)
- [Приоритеты](docs/ROADMAP.md), [выбор платформы](docs/PLATFORM_DECISION.md) и [историческая матрица функций](docs/ROADMAP_MATRIX.md)

## Running locally

### Docker Compose

1. Copy `.env.example` to `.env` and set `BOT_TOKEN`, `POSTGRES_PASSWORD`, `WEBAPP_URL`, and an explicit `COMPOSE_PROJECT_NAME`.
2. Start the stack:

   ```bash
   docker compose up --build
   ```

   The one-shot `migrate` service applies Alembic before the backend starts. If migration fails, the backend is not started. The stack also runs a local `stt` service (`faster-whisper`) for voice nutrition; optional Google Gemini voice extraction is configured via a backend-only `VOICE_ENV_FILE` outside the checkout (see [architecture docs](docs/ARCHITECTURE.md)).

3. Open `http://localhost:8080` to check the shell without authenticated data. To expose the Mini App with Cloudflare Tunnel, create a remotely-managed tunnel in Cloudflare, add a published application route from your public hostname to `http://frontend:80`, set `CLOUDFLARE_TUNNEL_TOKEN` and the matching `https://...` hostname as `WEBAPP_URL` in `.env`, then start the stack with:

   ```bash
   docker compose --profile tunnel up --build -d
   ```

   Set the same public URL as the bot's Mini App URL in BotFather. The tunnel token is a secret; keep it only in the deployment environment or ignored `.env` file. Cloudflare Tunnel makes an outbound connection from `cloudflared` to Cloudflare; the public hostname route is configured in the Cloudflare dashboard.
4. Send `/start` to the bot and open the Mini App.

Set `COMPOSE_PROJECT_NAME` explicitly for each environment so image, container, and volume names are predictable. If it is omitted, Compose derives a name from the directory, which is not a safe way to manage production.

### Backend

```bash
cd backend
python -m venv .venv
# activate the virtual environment
pip install -r requirements-dev.txt
alembic upgrade head
uvicorn app.main:app --reload
```

For local development, set `DATABASE_URL` (SQLite or PostgreSQL), `BOT_TOKEN`, and optionally `REDIS_URL`, `STT_URL`, and (for optional cloud audio extraction) `VOICE_GEMINI_ENABLED` and `VOICE_GEMINI_API_KEY`. Without `REDIS_URL`, rate limiting is disabled. Runtime dependencies are hash-locked in `requirements.txt`; `requirements-dev.txt` adds test tooling.

### Frontend

```bash
cd frontend
npm ci
npm run dev
```

The frontend calls the API from its own origin. For separate local servers, set `VITE_API_URL` to a reachable backend URL. A plain browser preview is intentionally unauthenticated; use a Telegram launch or an HTTPS tunnel for the real Mini App flow.

### Bot

```bash
cd bot
pip install -r requirements.txt
python main.py  # export BOT_TOKEN and WEBAPP_URL first
```

## Verification

Run `python -m pytest` in backend and `npm ci`, `npm run build`, `npm test` in frontend. Use disposable PostgreSQL and Redis services for integration tests (`TEST_POSTGRES_URL`, `TEST_POSTGRES_ADMIN_URL`, `TEST_REDIS_URL`). See [migration checks](docs/MIGRATIONS.md) and [Android tests](docs/ANDROID.md). On pushes to `main`, pull requests, and manual runs, GitHub Actions runs three parallel jobs: `frontend` (build, unit tests, `npm audit --audit-level=critical --omit=dev`), `android` (Preview APK, Gradle unit tests, signature/package check), and `backend` (`py_compile` for `bot/` and `stt/`, pytest against SQLite + PostgreSQL 16 + Redis 7, and `pg_restore` dump verification). It has no production deployment credentials.

## AI assistance

Codex assisted with the Android client, UI, tests, documentation and build automation.

OpenCode with KIMI K3 was used for initial project analysis and auditing; it was not used to generate the application code. DeepSeek assisted with documentation, debugging, and implementation of selected functions in the Focus Timer, Weather, and Nutrition/КБЖУ areas. The specific assisted implementations are marked with concise comments in the source. AI use is disclosed in accordance with CS50's final-project policy.
