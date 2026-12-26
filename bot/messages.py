"""Localized Telegram bot messages for Ukrainian, Russian, and English users."""

from typing import Literal

Lang = Literal["uk", "ru", "en"]

MESSAGES: dict[Lang, dict[str, str]] = {
    "ru": {
        "fallback_name": "друг",
        "welcome": (
            "Привет, {name}! Это <b>Personal Hub</b> — твой трекер тренировок и питания.\n\n"
            "• <b>Питание</b> — дневник, штрихкоды, фото тарелки и голосовой ввод прямо в этот чат\n"
            "• <b>Тренировки</b> — программы, расписание, таймер отдыха и история весов\n"
            "• <b>Прогресс</b> — вес, вода, шаги, серии и рекорды в одном месте\n\n"
            "Открывай Mini App ниже или просто отправь мне голосовое / фото еды."
        ),
        "open_app_btn": "🚀 Открыть Personal Hub",
        "android_apk_btn": "📱 Скачать для Android",
        "help": (
            "Personal Hub — трекер тренировок, питания и прогресса.\n\n"
            "• Нажми /start, чтобы открыть Mini App.\n"
            "• Отправь голосовое или фото тарелки — я посчитаю КБЖУ и предложу записать в дневник."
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
        "meal_analyzing_voice": "🎧 Распознаю голосовое…",
        "meal_analyzing_photo": "📸 Анализирую фото…",
        "meal_nothing_found": "Не удалось распознать блюда в каталоге. Попробуйте сказать чётче или сфотографировать ближе.",
        "meal_ai_unavailable": "Распознавание по фото сейчас недоступно.",
        "meal_voice_unavailable": "Распознавание голоса сейчас недоступно. Попробуйте написать блюдо текстом.",
        "meal_unsupported_format": "Этот формат файла не поддерживается. Отправьте голосовое, фото (JPEG/PNG/WebP), аудио или текст.",
        "meal_text_too_long": "Сообщение слишком длинное (максимум 500 символов). Опишите приём пищи короче.",
        "meal_text_hint": (
            "Отправь название блюда и вес текстом (например: <i>200 г творога и банан</i>), "
            "голосовое сообщение или фото тарелки — я посчитаю КБЖУ и предложу записать в дневник."
        ),
        "meal_rate_limited": "Лимит ИИ-распознавания исчерпан. Попробуйте позже.",
        "meal_parse_error": "Не удалось обработать сообщение. Попробуйте ещё раз.",
        "meal_too_large": "Файл слишком большой.",
        "meal_preview_header": "🍽 <b>Найдено:</b>",
        "meal_item_line": "• {name} — {grams} г · {kcal} ккал ({meal})",
        "meal_water_line": "💧 Вода: {ml} мл",
        "meal_total_line": "<b>Итого:</b> {kcal} ккал · Б {p} · У {c} · Ж {f} г",
        "meal_save_btn": "✅ Записать в дневник",
        "meal_cancel_btn": "❌ Отмена",
        "meal_saved": "✅ Записано в дневник ({kcal} ккал).",
        "meal_saved_water": "✅ Вода записана в дневник (+{ml} мл).",
        "meal_cancelled": "❌ Запись отменена.",
        "meal_draft_expired": "Эта карточка устарела. Отправьте голосовое или фото заново.",
        "meal_breakfast": "Завтрак",
        "meal_lunch": "Обед",
        "meal_dinner": "Ужин",
        "meal_snack": "Перекус",
        "evening_reminder": "Привет! За сегодня пока нет записей — отправь голосовое или фото еды, чтобы не потерять серию 🔥",
        "meal_pro_required": "⭐️ Эта функция доступна в <b>Personal Hub Pro</b>. Отправь /pro, чтобы узнать подробности.",
        "pro_info": (
            "<b>Personal Hub Pro</b> (30 дней):\n"
            "• Безлимитный ИИ-голос (Gemini)\n"
            "• Распознавание еды по фото тарелки\n"
            "• Голосовые и фото прямо в чат бота\n\n"
            "Базовый трекер тренировок, питания, воды и веса остаётся бесплатным."
        ),
        "pro_invoice_title": "Personal Hub Pro — 30 дней",
        "pro_invoice_desc": "Безлимитный ИИ-голос, фото еды и голосовой ввод прямо в чате бота.",
        "pro_activated": "⭐️ <b>Personal Hub Pro активирован!</b>\nДействует до: {until}",
        "payment_retry_error": "Оплата получена, но сервер не ответил вовремя. Пожалуйста, напишите в поддержку — мы активируем Pro вручную.",
        "admin_denied": "Нет доступа.",
        "admin_invalid_args": "Неверный telegram_id или количество дней.",
    },
    "uk": {
        "fallback_name": "друже",
        "welcome": (
            "Привіт, {name}! Це <b>Personal Hub</b> — твій трекер тренувань і харчування.\n\n"
            "• <b>Харчування</b> — щоденник, штрихкоди, фото тарілки та голосовий ввід просто в цей чат\n"
            "• <b>Тренування</b> — програми, розклад, таймер відпочинку та історія ваг\n"
            "• <b>Прогрес</b> — вага, вода, кроки, серії та рекорди в одному місці\n\n"
            "Відкривай Mini App нижче або просто надішли мені голосове / фото їжі."
        ),
        "open_app_btn": "🚀 Відкрити Personal Hub",
        "android_apk_btn": "📱 Завантажити для Android",
        "help": (
            "Personal Hub — трекер тренувань, харчування та прогресу.\n\n"
            "• Натисни /start, щоб відкрити Mini App.\n"
            "• Надішли голосове або фото тарілки — я порахую КБЖВ і запропоную записати в щоденник."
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
        "meal_analyzing_voice": "🎧 Розпізнаю голосове…",
        "meal_analyzing_photo": "📸 Аналізую фото…",
        "meal_nothing_found": "Не вдалося розпізнати страви в каталозі. Спробуйте сказати чіткіше або сфотографувати ближче.",
        "meal_ai_unavailable": "Розпізнавання за фото зараз недоступне.",
        "meal_voice_unavailable": "Розпізнавання голосу зараз недоступне. Спробуйте написати страву текстом.",
        "meal_unsupported_format": "Цей формат файлу не підтримується. Надішліть голосове, фото (JPEG/PNG/WebP), аудіо або текст.",
        "meal_text_too_long": "Повідомлення занадто довге (максимум 500 символів). Опишіть прийом їжі коротше.",
        "meal_text_hint": (
            "Надішли назву страви та вагу текстом (наприклад: <i>200 г сиру і банан</i>), "
            "голосове повідомлення або фото тарілки — я порахую КБЖВ і запропоную записати в щоденник."
        ),
        "meal_rate_limited": "Ліміт ШІ-розпізнавання вичерпано. Спробуйте пізніше.",
        "meal_parse_error": "Не вдалося обробити повідомлення. Спробуйте ще раз.",
        "meal_too_large": "Файл занадто великий.",
        "meal_preview_header": "🍽 <b>Знайдено:</b>",
        "meal_item_line": "• {name} — {grams} г · {kcal} ккал ({meal})",
        "meal_water_line": "💧 Вода: {ml} мл",
        "meal_total_line": "<b>Разом:</b> {kcal} ккал · Б {p} · В {c} · Ж {f} г",
        "meal_save_btn": "✅ Записати в щоденник",
        "meal_cancel_btn": "❌ Скасувати",
        "meal_saved": "✅ Записано в щоденник ({kcal} ккал).",
        "meal_saved_water": "✅ Воду записано в щоденник (+{ml} мл).",
        "meal_cancelled": "❌ Запис скасовано.",
        "meal_draft_expired": "Ця картка застаріла. Надішліть голосове або фото знову.",
        "meal_breakfast": "Сніданок",
        "meal_lunch": "Обід",
        "meal_dinner": "Вечеря",
        "meal_snack": "Перекус",
        "evening_reminder": "Привіт! За сьогодні поки немає записів — надішли голосове або фото їжі, щоб не втратити серію 🔥",
        "meal_pro_required": "⭐️ Ця функція доступна в <b>Personal Hub Pro</b>. Надішли /pro, щоб дізнатися деталі.",
        "pro_info": (
            "<b>Personal Hub Pro</b> (30 днів):\n"
            "• Безлімітний ШІ-голос (Gemini)\n"
            "• Розпізнавання їжі за фото тарілки\n"
            "• Голосові та фото просто в чат бота\n\n"
            "Базовий трекер тренувань, харчування, води та ваги залишається безкоштовним."
        ),
        "pro_invoice_title": "Personal Hub Pro — 30 днів",
        "pro_invoice_desc": "Безлімітний ШІ-голос, фото їжі та голосовий ввід просто в чаті бота.",
        "pro_activated": "⭐️ <b>Personal Hub Pro активовано!</b>\nДіє до: {until}",
        "payment_retry_error": "Оплату отримано, але сервер не відповів вчасно. Будь ласка, напишіть у підтримку — ми активуємо Pro вручну.",
        "admin_denied": "Немає доступу.",
        "admin_invalid_args": "Невірний telegram_id або кількість днів.",
    },
    "en": {
        "fallback_name": "friend",
        "welcome": (
            "Hi, {name}! Welcome to <b>Personal Hub</b> — your workout and nutrition tracker.\n\n"
            "• <b>Nutrition</b> — food diary, barcode scanner, plate photos, and voice logging right in this chat\n"
            "• <b>Workouts</b> — programs, schedule, rest timer, and lifting history\n"
            "• <b>Progress</b> — weight, water, steps, streaks, and personal records in one place\n\n"
            "Open the Mini App below or send me a voice note / meal photo."
        ),
        "open_app_btn": "🚀 Open Personal Hub",
        "android_apk_btn": "📱 Download for Android",
        "help": (
            "Personal Hub is your workout, nutrition, and progress tracker.\n\n"
            "• Send /start to open the Mini App.\n"
            "• Send a voice note or meal photo — I'll estimate macros and let you log it in one tap."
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
        "meal_analyzing_voice": "🎧 Transcribing voice note…",
        "meal_analyzing_photo": "📸 Analyzing meal photo…",
        "meal_nothing_found": "Couldn't match any foods in the catalog. Try speaking clearly or taking a closer photo.",
        "meal_ai_unavailable": "Photo recognition is currently unavailable.",
        "meal_voice_unavailable": "Voice transcription is currently unavailable. Try typing the meal as text.",
        "meal_unsupported_format": "This file format is not supported. Please send a voice note, photo (JPEG/PNG/WebP), audio, or text.",
        "meal_text_too_long": "Message is too long (maximum 500 characters). Please keep it shorter.",
        "meal_text_hint": (
            "Send a meal description as text (for example: <i>200 g cottage cheese and a banana</i>), "
            "a voice note, or a plate photo — I'll estimate macros and let you save it to your diary."
        ),
        "meal_rate_limited": "AI recognition limit reached. Try again later.",
        "meal_parse_error": "Could not process message. Please try again.",
        "meal_too_large": "File is too large.",
        "meal_preview_header": "🍽 <b>Found:</b>",
        "meal_item_line": "• {name} — {grams} g · {kcal} kcal ({meal})",
        "meal_water_line": "💧 Water: {ml} ml",
        "meal_total_line": "<b>Total:</b> {kcal} kcal · P {p} · C {c} · F {f} g",
        "meal_save_btn": "✅ Save to diary",
        "meal_cancel_btn": "❌ Cancel",
        "meal_saved": "✅ Saved to diary ({kcal} kcal).",
        "meal_saved_water": "✅ Water saved to diary (+{ml} ml).",
        "meal_cancelled": "❌ Cancelled.",
        "meal_draft_expired": "This preview has expired. Please send the voice note or photo again.",
        "meal_breakfast": "Breakfast",
        "meal_lunch": "Lunch",
        "meal_dinner": "Dinner",
        "meal_snack": "Snack",
        "evening_reminder": "Hi! Nothing is logged today yet — send a voice note or meal photo to keep your streak alive 🔥",
        "meal_pro_required": "⭐️ This feature is part of <b>Personal Hub Pro</b>. Send /pro for details.",
        "pro_info": (
            "<b>Personal Hub Pro</b> (30 days):\n"
            "• Unlimited AI voice (Gemini)\n"
            "• Meal photo recognition\n"
            "• Voice & photo logging right in this bot\n\n"
            "Core workouts, food diary, water, and weight tracking stay free."
        ),
        "pro_invoice_title": "Personal Hub Pro — 30 days",
        "pro_invoice_desc": "Unlimited AI voice, meal photo recognition, and bot chat logging.",
        "pro_activated": "⭐️ <b>Personal Hub Pro activated!</b>\nActive until: {until}",
        "payment_retry_error": "Payment received, but the server didn't respond in time. Please contact support and we'll activate Pro manually.",
        "admin_denied": "Access denied.",
        "admin_invalid_args": "Invalid telegram_id or number of days.",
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
