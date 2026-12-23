"""Localized Telegram bot messages for Ukrainian, Russian, and English users."""

from typing import Literal

Lang = Literal["uk", "ru", "en"]

MESSAGES: dict[Lang, dict[str, str]] = {
    "ru": {
        "fallback_name": "друг",
        "welcome": (
            "Привет, {name}! Это <b>Personal Hub</b> — твой трекер тренировок и питания.\n\n"
            "• <b>Питание</b> — дневник, штрихкоды и голосовой ввод еды (Whisper / Gemini)\n"
            "• <b>Тренировки</b> — программы, расписание, таймер отдыха и история весов\n"
            "• <b>Прогресс</b> — вес, вода, шаги и рекорды в одном месте\n\n"
            "Открывай Mini App ниже, чтобы начать."
        ),
        "open_app_btn": "🚀 Открыть Personal Hub",
        "android_apk_btn": "📱 Скачать для Android",
        "help": (
            "Personal Hub — трекер тренировок, питания и прогресса.\n\n"
            "Нажми /start, чтобы открыть Mini App, или подтверждай вход в Android-приложении прямо здесь."
        ),
        "auth_invalid": "Недействительная или устаревшая ссылка входа. Запросите новый вход в Personal Hub.",
        "auth_prompt": "Подтвердить вход в приложение Personal Hub на Android с этим аккаунтом Telegram?",
        "auth_confirm_btn": "✅ Подтвердить вход в Personal Hub",
        "auth_cancel_btn": "❌ Отмена",
        "auth_confirmed": "✅ Вход подтверждён! Вернитесь в приложение Personal Hub на телефоне.",
        "auth_cancelled": "❌ Вход отменён.",
        "auth_expired": "Этот запрос на вход истёк. Начните заново в Personal Hub.",
        "auth_already_processed": "Этот запрос на вход уже обработан.",
        "auth_server_error": "Сервер временно недоступен. Попробуйте ещё раз.",
        "auth_failed": "Не удалось обработать запрос на вход.",
        "auth_invalid_request": "Некорректный запрос.",
    },
    "uk": {
        "fallback_name": "друже",
        "welcome": (
            "Привіт, {name}! Це <b>Personal Hub</b> — твій трекер тренувань і харчування.\n\n"
            "• <b>Харчування</b> — щоденник, штрихкоди та голосовий ввід їжі (Whisper / Gemini)\n"
            "• <b>Тренування</b> — програми, розклад, таймер відпочинку та історія ваг\n"
            "• <b>Прогрес</b> — вага, вода, кроки та рекорди в одному місці\n\n"
            "Відкривай Mini App нижче, щоб почати."
        ),
        "open_app_btn": "🚀 Відкрити Personal Hub",
        "android_apk_btn": "📱 Завантажити для Android",
        "help": (
            "Personal Hub — трекер тренувань, харчування та прогресу.\n\n"
            "Натисни /start, щоб відкрити Mini App, або підтверджуй вхід в Android-застосунку просто тут."
        ),
        "auth_invalid": "Недійсне або застаріле посилання входу. Запитайте новий вхід у Personal Hub.",
        "auth_prompt": "Підтвердити вхід у застосунок Personal Hub на Android із цим акаунтом Telegram?",
        "auth_confirm_btn": "✅ Підтвердити вхід у Personal Hub",
        "auth_cancel_btn": "❌ Скасувати",
        "auth_confirmed": "✅ Вхід підтверджено! Поверніться у застосунок Personal Hub на телефоні.",
        "auth_cancelled": "❌ Вхід скасовано.",
        "auth_expired": "Цей запит на вхід минув. Почніть спочатку в Personal Hub.",
        "auth_already_processed": "Цей запит на вхід уже оброблено.",
        "auth_server_error": "Сервер тимчасово недоступний. Спробуйте ще раз.",
        "auth_failed": "Не вдалося обробити запит на вхід.",
        "auth_invalid_request": "Некоректний запит.",
    },
    "en": {
        "fallback_name": "friend",
        "welcome": (
            "Hi, {name}! Welcome to <b>Personal Hub</b> — your workout and nutrition tracker.\n\n"
            "• <b>Nutrition</b> — food diary, barcode scanner, and voice logging (Whisper / Gemini)\n"
            "• <b>Workouts</b> — programs, schedule, rest timer, and lifting history\n"
            "• <b>Progress</b> — weight, water, steps, and personal records in one place\n\n"
            "Open the Mini App below to get started."
        ),
        "open_app_btn": "🚀 Open Personal Hub",
        "android_apk_btn": "📱 Download for Android",
        "help": (
            "Personal Hub is your workout, nutrition, and progress tracker.\n\n"
            "Send /start to open the Mini App, or approve Android app sign-in right here."
        ),
        "auth_invalid": "Invalid or expired login link. Please request a new login in Personal Hub.",
        "auth_prompt": "Confirm signing in to your Personal Hub Android app with this Telegram account?",
        "auth_confirm_btn": "✅ Confirm login to Personal Hub",
        "auth_cancel_btn": "❌ Cancel",
        "auth_confirmed": "✅ Login confirmed! Return to the Personal Hub app on your phone.",
        "auth_cancelled": "❌ Login cancelled.",
        "auth_expired": "This login request has expired. Please start again in Personal Hub.",
        "auth_already_processed": "This login request has already been processed.",
        "auth_server_error": "Server is temporarily unavailable. Try again.",
        "auth_failed": "Could not process login request.",
        "auth_invalid_request": "Invalid request.",
    },
}


def resolve_lang(language_code: str | None) -> Lang:
    if not language_code:
        return "en"
    code = language_code.strip().lower()
    if code.startswith("uk"):
        return "uk"
    if code.startswith("ru"):
        return "ru"
    return "en"


def get_msg(language_code: str | None, key: str) -> str:
    lang = resolve_lang(language_code)
    return MESSAGES[lang][key]


def format_welcome(language_code: str | None, first_name: str | None) -> str:
    lang = resolve_lang(language_code)
    safe_name = (first_name or "").strip() or MESSAGES[lang]["fallback_name"]
    return MESSAGES[lang]["welcome"].format(name=safe_name)
