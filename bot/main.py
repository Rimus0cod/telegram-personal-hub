import asyncio
import base64
import hashlib
import hmac
import html
from io import BytesIO
import json
import logging
import re
import secrets
import time
import aiohttp
from aiogram import Bot, Dispatcher, F, Router
from aiogram.enums import ParseMode
from aiogram.exceptions import (
    TelegramBadRequest,
    TelegramForbiddenError,
    TelegramRetryAfter,
)
from aiogram.filters import CommandStart, Command
from aiogram.filters.command import CommandObject
from aiogram.types import (
    CallbackQuery,
    ErrorEvent,
    InlineKeyboardButton,
    InlineKeyboardMarkup,
    LabeledPrice,
    Message,
    PreCheckoutQuery,
    WebAppInfo,
)
from config import (
    ADMIN_TELEGRAM_IDS,
    ANDROID_APK_URL,
    BACKEND_INTERNAL_URL,
    BOT_TOKEN,
    PRO_STARS_PRICE,
    WEBAPP_URL,
)
from messages import format_welcome, get_msg, resolve_lang

logger = logging.getLogger(__name__)
router = Router()

_MAX_VOICE_BYTES = 1_500_000
_MAX_PHOTO_BYTES = 5 * 1024 * 1024
_MAX_TEXT_CHARS = 500
_MAX_PREVIEW_CHARS = 3900
_DRAFT_TTL_SECONDS = 15 * 60
_MAX_DRAFTS = 500
_NONCE_RE = re.compile(r"^[A-Za-z0-9_-]{8,44}$")
_ALLOWED_IMAGE_MIMES = frozenset({"image/jpeg", "image/jpg", "image/png", "image/webp"})
_ALLOWED_AUDIO_MIMES = frozenset({
    "audio/ogg",
    "audio/opus",
    "audio/mpeg",
    "audio/mp3",
    "audio/mp4",
    "audio/m4a",
    "audio/x-m4a",
    "audio/wav",
    "audio/x-wav",
    "audio/webm",
    "audio/aac",
})

# draft_id -> (expires_at_epoch, telegram_user_id, log_payload)
_pending_meals: dict[str, tuple[float, int, dict]] = {}
_http_session: aiohttp.ClientSession | None = None


def _get_http_session() -> aiohttp.ClientSession:
    global _http_session
    if _http_session is None or _http_session.closed:
        connector = aiohttp.TCPConnector(limit=30, keepalive_timeout=30)
        _http_session = aiohttp.ClientSession(connector=connector)
    return _http_session


async def close_http_session() -> None:
    global _http_session
    if _http_session is not None and not _http_session.closed:
        await _http_session.close()
    _http_session = None


def _prune_drafts(now: float) -> None:
    expired = [key for key, (exp, _, _) in _pending_meals.items() if exp <= now]
    for key in expired:
        _pending_meals.pop(key, None)
    if len(_pending_meals) > _MAX_DRAFTS:
        oldest = sorted(_pending_meals.items(), key=lambda item: item[1][0])
        for key, _ in oldest[: len(_pending_meals) - _MAX_DRAFTS]:
            _pending_meals.pop(key, None)


def _telegram_user_dict(user) -> dict:
    return {
        "id": user.id,
        "first_name": user.first_name,
        "last_name": user.last_name,
        "username": user.username,
    }


def _parse_json_dict(raw: str) -> dict | None:
    try:
        parsed = json.loads(raw)
    except (ValueError, TypeError):
        return None
    return parsed if isinstance(parsed, dict) else None


def _open_app_keyboard(user_lang: str | None) -> InlineKeyboardMarkup:
    rows = [[InlineKeyboardButton(text=get_msg(user_lang, "open_app_btn"), web_app=WebAppInfo(url=WEBAPP_URL))]]
    if ANDROID_APK_URL.startswith(("https://", "http://")):
        rows.append([InlineKeyboardButton(text=get_msg(user_lang, "android_apk_btn"), url=ANDROID_APK_URL)])
    return InlineKeyboardMarkup(inline_keyboard=rows)


async def _safe_edit_text(msg, text: str, **kwargs) -> None:
    if not isinstance(msg, Message):
        return
    try:
        await msg.edit_text(text, **kwargs)
    except TelegramBadRequest as exc:
        if "message is not modified" in str(exc).lower():
            return
        logger.warning("Failed to edit Telegram message (%s); sending new reply", type(exc).__name__)
        try:
            await msg.answer(text, **kwargs)
        except Exception as fallback_exc:
            logger.warning("Fallback answer failed (%s)", type(fallback_exc).__name__)


async def _reply_hint(message: Message, user_lang: str | None) -> None:
    await message.answer(
        get_msg(user_lang, "meal_text_hint"),
        reply_markup=_open_app_keyboard(user_lang),
        parse_mode=ParseMode.HTML,
    )


async def _post_backend_signed(path: str, payload: dict, timeout_s: float = 10.0) -> tuple[int, str]:
    raw_body = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    ts = str(int(time.time()))
    sig = hmac.new(BOT_TOKEN.encode("utf-8"), f"{ts}.".encode("utf-8") + raw_body, hashlib.sha256).hexdigest()
    headers = {
        "Content-Type": "application/json",
        "X-Bot-Timestamp": ts,
        "X-Bot-Signature": sig,
    }
    session = _get_http_session()
    timeout = aiohttp.ClientTimeout(total=timeout_s)
    async with session.post(f"{BACKEND_INTERNAL_URL}{path}", data=raw_body, headers=headers, timeout=timeout) as resp:
        text = await resp.text()
        if resp.status >= 400:
            logger.warning("Backend %s returned HTTP %s", path, resp.status)
        return resp.status, text


async def _post_mobile_auth_decision(nonce: str, approved: bool, user) -> tuple[int, str]:
    payload = {
        "nonce": nonce,
        "approved": approved,
        "telegram_user": _telegram_user_dict(user) if approved else None,
    }
    return await _post_backend_signed("/api/v1/auth/mobile/approve", payload, timeout_s=10.0)


def _prepare_meal_draft(user_lang: str | None, parsed: dict) -> tuple[list[dict], int, str, int]:
    default_meal = parsed.get("meal_type") or "snack"
    if default_meal not in {"breakfast", "lunch", "dinner", "snack"}:
        default_meal = "snack"
    water_ml = max(0, int(parsed.get("water_ml") or 0))
    matched_items: list[dict] = []
    total_kcal = 0
    total_p = 0.0
    total_c = 0.0
    total_f = 0.0
    header_lines = [get_msg(user_lang, "meal_preview_header")]
    transcript = str(parsed.get("transcript") or "").strip()
    if transcript:
        if len(transcript) > 280:
            transcript = transcript[:277].rstrip() + "…"
        header_lines.append(f"<i>{html.escape(transcript)}</i>")
    header_lines.append("")

    item_lines: list[str] = []
    for item in parsed.get("items") or []:
        if not item.get("matched"):
            continue
        grams = max(1, int(round(float(item.get("grams") or 100))))
        ratio = grams / 100.0
        kcal = int(round(float(item.get("kcal_per_100g") or 0) * ratio))
        p = None if item.get("protein_per_100g") is None else round(float(item["protein_per_100g"]) * ratio, 1)
        c = None if item.get("carbs_per_100g") is None else round(float(item["carbs_per_100g"]) * ratio, 1)
        f = None if item.get("fat_per_100g") is None else round(float(item["fat_per_100g"]) * ratio, 1)
        meal_type = item.get("meal_type") or default_meal
        if meal_type not in {"breakfast", "lunch", "dinner", "snack"}:
            meal_type = default_meal
        name = str(item.get("name") or "").strip()[:160]
        if not name:
            continue
        matched_items.append({
            "name": name,
            "meal_type": meal_type,
            "grams": grams,
            "calories": kcal,
            "protein": p,
            "carbs": c,
            "fat": f,
        })
        total_kcal += kcal
        total_p += p or 0.0
        total_c += c or 0.0
        total_f += f or 0.0
        meal_label = get_msg(user_lang, f"meal_{meal_type}")
        item_lines.append(get_msg(user_lang, "meal_item_line").format(
            name=html.escape(name), grams=grams, kcal=kcal, meal=meal_label,
        ))

    footer_lines: list[str] = []
    if water_ml > 0:
        footer_lines.append(get_msg(user_lang, "meal_water_line").format(ml=water_ml))
    if matched_items:
        footer_lines.append("")
        footer_lines.append(get_msg(user_lang, "meal_total_line").format(
            kcal=total_kcal, p=round(total_p), c=round(total_c), f=round(total_f),
        ))

    header_block = "\n".join(header_lines)
    footer_block = "\n".join(footer_lines)
    reserve = len(header_block) + len(footer_block) + 32
    budget = max(0, _MAX_PREVIEW_CHARS - reserve)

    kept_items: list[str] = []
    used = 0
    truncated = 0
    for idx, line in enumerate(item_lines):
        addition = len(line) + (1 if kept_items else 0)
        if used + addition <= budget:
            kept_items.append(line)
            used += addition
        else:
            truncated = len(item_lines) - idx
            break
    if truncated > 0:
        kept_items.append(f"… (+{truncated})")

    parts = [header_block]
    if kept_items:
        parts.append("\n".join(kept_items))
    if footer_block:
        parts.append(footer_block)
    preview_text = "\n".join(parts)
    if len(preview_text) > _MAX_PREVIEW_CHARS:
        preview_text = "\n".join(
            [get_msg(user_lang, "meal_preview_header"), *kept_items, footer_block]
        ).strip()[:_MAX_PREVIEW_CHARS]

    return matched_items, water_ml, preview_text, total_kcal


async def _send_meal_draft(
    target_msg: Message,
    user_id: int,
    user_lang: str | None,
    parsed: dict,
    *,
    edit_existing: bool,
) -> bool:
    matched_items, water_ml, preview_text, total_kcal = _prepare_meal_draft(user_lang, parsed)
    if not matched_items and water_ml <= 0:
        return False

    now = time.time()
    _prune_drafts(now)
    draft_id = secrets.token_urlsafe(8)
    _pending_meals[draft_id] = (
        now + _DRAFT_TTL_SECONDS,
        user_id,
        {
            "water_ml": water_ml,
            "items": matched_items,
            "total_kcal": total_kcal,
        },
    )
    keyboard = InlineKeyboardMarkup(inline_keyboard=[[
        InlineKeyboardButton(text=get_msg(user_lang, "meal_save_btn"), callback_data=f"meal_save:{draft_id}"),
        InlineKeyboardButton(text=get_msg(user_lang, "meal_cancel_btn"), callback_data=f"meal_cancel:{draft_id}"),
    ]])
    if edit_existing:
        await _safe_edit_text(target_msg, preview_text, reply_markup=keyboard, parse_mode=ParseMode.HTML)
    else:
        await target_msg.answer(preview_text, reply_markup=keyboard, parse_mode=ParseMode.HTML)
    return True


def _normalize_content_type(content_type: str) -> str:
    return content_type.partition(";")[0].strip().lower()


async def _handle_media_meal(message: Message, kind: str, file_id: str, file_size: int | None, content_type: str) -> None:
    if not message.from_user or not message.bot:
        return
    user_lang = message.from_user.language_code
    max_bytes = _MAX_VOICE_BYTES if kind == "voice" else _MAX_PHOTO_BYTES
    mime = _normalize_content_type(content_type)
    allowed = _ALLOWED_AUDIO_MIMES if kind == "voice" else _ALLOWED_IMAGE_MIMES
    if mime not in allowed:
        await message.answer(get_msg(user_lang, "meal_unsupported_format"))
        return
    if file_size and file_size > max_bytes:
        await message.answer(get_msg(user_lang, "meal_too_large"))
        return

    status_key = "meal_analyzing_voice" if kind == "voice" else "meal_analyzing_photo"
    status_msg = await message.answer(get_msg(user_lang, status_key))

    try:
        tg_file = await message.bot.get_file(file_id)
        if not tg_file.file_path:
            raise ValueError("Missing file_path")
        buf = BytesIO()
        await message.bot.download_file(tg_file.file_path, destination=buf)
        raw_media = buf.getvalue()
        if not raw_media or len(raw_media) > max_bytes:
            await _safe_edit_text(status_msg, get_msg(user_lang, "meal_too_large"))
            return

        payload = {
            "telegram_user": _telegram_user_dict(message.from_user),
            "lang": resolve_lang(user_lang),
            "kind": kind,
            "content_type": mime,
            "data_b64": base64.b64encode(raw_media).decode("ascii"),
        }
        status_code, body = await _post_backend_signed("/api/v1/nutrition/bot/parse", payload, timeout_s=45.0)
    except Exception as exc:
        logger.warning("Media meal parse failed (%s)", type(exc).__name__)
        await _safe_edit_text(status_msg, get_msg(user_lang, "meal_parse_error"))
        return

    if status_code == 402:
        await _safe_edit_text(status_msg, get_msg(user_lang, "meal_pro_required"), parse_mode=ParseMode.HTML)
        return
    if status_code == 413:
        await _safe_edit_text(status_msg, get_msg(user_lang, "meal_too_large"))
        return
    if status_code == 415:
        await _safe_edit_text(status_msg, get_msg(user_lang, "meal_unsupported_format"))
        return
    if status_code == 503:
        unavail_key = "meal_voice_unavailable" if kind == "voice" else "meal_ai_unavailable"
        await _safe_edit_text(status_msg, get_msg(user_lang, unavail_key))
        return
    if status_code == 429:
        await _safe_edit_text(status_msg, get_msg(user_lang, "meal_rate_limited"))
        return
    if status_code != 200:
        await _safe_edit_text(status_msg, get_msg(user_lang, "meal_parse_error"))
        return

    parsed = _parse_json_dict(body)
    if parsed is None:
        await _safe_edit_text(status_msg, get_msg(user_lang, "meal_parse_error"))
        return

    sent = await _send_meal_draft(status_msg, message.from_user.id, user_lang, parsed, edit_existing=True)
    if not sent:
        await _safe_edit_text(status_msg, get_msg(user_lang, "meal_nothing_found"))


@router.message(CommandStart())
async def start(message: Message, command: CommandObject):
    user_lang = message.from_user.language_code if message.from_user else None
    args = (command.args or "").strip()
    if args.startswith("auth_"):
        nonce = args[5:].strip()
        if not _NONCE_RE.fullmatch(nonce):
            await message.answer(get_msg(user_lang, "auth_invalid"))
            return
        keyboard = InlineKeyboardMarkup(inline_keyboard=[
            [InlineKeyboardButton(text=get_msg(user_lang, "auth_confirm_btn"), callback_data=f"mobile_auth_approve:{nonce}")],
            [InlineKeyboardButton(text=get_msg(user_lang, "auth_cancel_btn"), callback_data=f"mobile_auth_deny:{nonce}")],
        ])
        await message.answer(get_msg(user_lang, "auth_prompt"), reply_markup=keyboard)
        return

    first_name = html.escape(message.from_user.first_name) if message.from_user and message.from_user.first_name else None
    await message.answer(
        format_welcome(user_lang, first_name),
        reply_markup=_open_app_keyboard(user_lang),
        parse_mode=ParseMode.HTML,
    )


@router.message(F.voice)
async def handle_voice_meal(message: Message):
    if not message.voice:
        return
    await _handle_media_meal(
        message,
        kind="voice",
        file_id=message.voice.file_id,
        file_size=message.voice.file_size,
        content_type=message.voice.mime_type or "audio/ogg",
    )


@router.message(F.audio)
async def handle_audio_meal(message: Message):
    if not message.audio:
        return
    await _handle_media_meal(
        message,
        kind="voice",
        file_id=message.audio.file_id,
        file_size=message.audio.file_size,
        content_type=message.audio.mime_type or "audio/mpeg",
    )


@router.message(F.photo)
async def handle_photo_meal(message: Message):
    if not message.photo:
        return
    photo = message.photo[-1]
    await _handle_media_meal(
        message,
        kind="photo",
        file_id=photo.file_id,
        file_size=photo.file_size,
        content_type="image/jpeg",
    )


@router.message(F.document)
async def handle_document_meal(message: Message):
    if not message.document:
        return
    user_lang = message.from_user.language_code if message.from_user else None
    mime = _normalize_content_type(message.document.mime_type or "")
    if mime in _ALLOWED_IMAGE_MIMES:
        await _handle_media_meal(
            message,
            kind="photo",
            file_id=message.document.file_id,
            file_size=message.document.file_size,
            content_type=mime,
        )
        return
    if mime in _ALLOWED_AUDIO_MIMES:
        await _handle_media_meal(
            message,
            kind="voice",
            file_id=message.document.file_id,
            file_size=message.document.file_size,
            content_type=mime,
        )
        return
    await message.answer(get_msg(user_lang, "meal_unsupported_format"))


@router.callback_query(F.data.startswith("meal_save:") | F.data.startswith("meal_cancel:"))
async def handle_meal_callback(callback: CallbackQuery):
    user_lang = callback.from_user.language_code if callback.from_user else None
    data = callback.data or ""
    is_save = data.startswith("meal_save:")
    draft_id = data.split(":", 1)[1] if ":" in data else ""
    _prune_drafts(time.time())
    entry = _pending_meals.get(draft_id)
    if entry is None:
        await _safe_edit_text(callback.message, get_msg(user_lang, "meal_draft_expired"))
        await callback.answer()
        return
    if callback.from_user is None or entry[1] != callback.from_user.id:
        await callback.answer(get_msg(user_lang, "auth_invalid_request"), show_alert=True)
        return

    entry = _pending_meals.pop(draft_id)
    _, _, draft = entry
    if not is_save:
        await _safe_edit_text(callback.message, get_msg(user_lang, "meal_cancelled"))
        await callback.answer()
        return

    payload = {
        "telegram_user": _telegram_user_dict(callback.from_user),
        "water_ml": draft["water_ml"],
        "items": draft["items"],
    }
    try:
        status_code, _ = await _post_backend_signed("/api/v1/nutrition/bot/log", payload, timeout_s=15.0)
    except Exception as exc:
        logger.warning("Meal log callback failed (%s)", type(exc).__name__)
        _pending_meals[draft_id] = entry
        await callback.answer(get_msg(user_lang, "auth_server_error"), show_alert=True)
        return

    if status_code == 200:
        if not draft["items"] and draft["water_ml"] > 0:
            text = get_msg(user_lang, "meal_saved_water").format(ml=draft["water_ml"])
        else:
            text = get_msg(user_lang, "meal_saved").format(kcal=draft["total_kcal"])
        await _safe_edit_text(callback.message, text)
        await callback.answer()
    elif status_code >= 500:
        _pending_meals[draft_id] = entry
        await callback.answer(get_msg(user_lang, "auth_server_error"), show_alert=True)
    else:
        await callback.answer(get_msg(user_lang, "meal_parse_error"), show_alert=True)


@router.callback_query(F.data.startswith("mobile_auth_approve:") | F.data.startswith("mobile_auth_deny:"))
async def handle_mobile_auth_callback(callback: CallbackQuery):
    user_lang = callback.from_user.language_code if callback.from_user else None
    data = callback.data or ""
    approved = data.startswith("mobile_auth_approve:")
    nonce = data.split(":", 1)[1] if ":" in data else ""
    if not _NONCE_RE.fullmatch(nonce) or callback.from_user is None:
        await callback.answer(get_msg(user_lang, "auth_invalid_request"), show_alert=True)
        return
    try:
        status_code, _ = await _post_mobile_auth_decision(nonce, approved, callback.from_user)
    except Exception as exc:
        logger.warning("Mobile auth callback failed (%s)", type(exc).__name__)
        await callback.answer(get_msg(user_lang, "auth_server_error"), show_alert=True)
        return

    if status_code == 200:
        text_key = "auth_confirmed" if approved else "auth_cancelled"
        await _safe_edit_text(callback.message, get_msg(user_lang, text_key))
        await callback.answer()
    elif status_code in (404, 410):
        await _safe_edit_text(callback.message, get_msg(user_lang, "auth_expired"))
        await callback.answer()
    elif status_code == 409:
        await _safe_edit_text(callback.message, get_msg(user_lang, "auth_already_processed"))
        await callback.answer()
    else:
        await callback.answer(get_msg(user_lang, "auth_failed"), show_alert=True)


@router.callback_query()
async def handle_unknown_callback(callback: CallbackQuery):
    user_lang = callback.from_user.language_code if callback.from_user else None
    await callback.answer(get_msg(user_lang, "auth_invalid_request"))


@router.message(Command("help"))
async def help_command(message: Message):
    user_lang = message.from_user.language_code if message.from_user else None
    await message.answer(get_msg(user_lang, "help"))


def _is_admin(message: Message) -> bool:
    return bool(message.from_user and message.from_user.id in ADMIN_TELEGRAM_IDS)


@router.message(Command("stats"))
async def stats_command(message: Message):
    user_lang = message.from_user.language_code if message.from_user else None
    if not _is_admin(message) or not message.from_user:
        await message.answer(get_msg(user_lang, "admin_denied"))
        return
    try:
        status_code, body = await _post_backend_signed(
            "/api/v1/bot/admin/stats",
            {"admin_telegram_id": message.from_user.id},
            timeout_s=15.0,
        )
    except Exception as exc:
        logger.warning("Admin stats failed (%s)", type(exc).__name__)
        await message.answer(get_msg(user_lang, "auth_server_error"))
        return
    if status_code == 403:
        await message.answer(get_msg(user_lang, "admin_denied"))
        return
    if status_code != 200:
        await message.answer(get_msg(user_lang, "auth_server_error"))
        return
    data = _parse_json_dict(body)
    if data is None:
        await message.answer(get_msg(user_lang, "auth_server_error"))
        return
    mode = "ON" if data.get("pro_enforcement_enabled") else "OFF"
    text = (
        "<b>Personal Hub — Статистика</b>\n\n"
        f"👥 Всего юзеров: <b>{data['total_users']}</b> "
        f"(+{data['new_users_24h']} / 24ч · +{data['new_users_7d']} / 7д)\n"
        f"🔥 Активных: DAU <b>{data['dau_24h']}</b> · WAU <b>{data['wau_7d']}</b>\n"
        f"🍽 Записей еды: <b>{data['meals_total']}</b> "
        f"({data['meals_24h']} / 24ч · {data['meals_7d']} / 7д)\n"
        f"🏋️ Тренировок: <b>{data['workouts_total']}</b> "
        f"({data['workouts_24h']} / 24ч · {data['workouts_7d']} / 7д)\n"
        f"✨ Gemini-запросов: <b>{data['ai_requests_total']}</b> "
        f"({data['ai_requests_24h']} / 24ч · {data['ai_requests_7d']} / 7д)\n"
        f"⭐️ Pro активных: <b>{data['pro_active_users']}</b> (гейтинг: {mode})"
    )
    await message.answer(text, parse_mode=ParseMode.HTML)


async def _admin_update_pro(message: Message, command: CommandObject, revoke: bool = False) -> None:
    user_lang = message.from_user.language_code if message.from_user else None
    if not _is_admin(message) or not message.from_user:
        await message.answer(get_msg(user_lang, "admin_denied"))
        return
    parts = (command.args or "").split()
    if not parts:
        usage = "/revoke_pro &lt;telegram_id&gt;" if revoke else "/grant_pro &lt;telegram_id&gt; [days=30]"
        await message.answer(f"Использование: <code>{usage}</code>", parse_mode=ParseMode.HTML)
        return
    try:
        target_id = int(parts[0])
        days = 0 if revoke else (int(parts[1]) if len(parts) > 1 else 30)
    except ValueError:
        await message.answer(get_msg(user_lang, "admin_invalid_args"))
        return
    if target_id <= 0:
        await message.answer(get_msg(user_lang, "admin_invalid_args"))
        return
    try:
        status_code, body = await _post_backend_signed(
            "/api/v1/bot/admin/pro",
            {
                "admin_telegram_id": message.from_user.id,
                "target_telegram_id": target_id,
                "days": max(0, min(3650, days)),
            },
            timeout_s=15.0,
        )
    except Exception as exc:
        logger.warning("Admin Pro update failed (%s)", type(exc).__name__)
        await message.answer(get_msg(user_lang, "auth_server_error"))
        return
    if status_code == 404:
        await message.answer(f"Пользователь {target_id} не найден.")
        return
    if status_code != 200:
        await message.answer(get_msg(user_lang, "auth_server_error"))
        return
    res = _parse_json_dict(body)
    if res is None:
        await message.answer(get_msg(user_lang, "auth_server_error"))
        return
    if res.get("is_pro"):
        until = str(res.get("pro_until") or "")[:10]
        await message.answer(f"⭐️ Pro выдан пользователю <code>{target_id}</code> до <b>{until}</b>.", parse_mode=ParseMode.HTML)
    else:
        await message.answer(f"Pro отключён для пользователя <code>{target_id}</code>.", parse_mode=ParseMode.HTML)


@router.message(Command("grant_pro"))
async def grant_pro_command(message: Message, command: CommandObject):
    await _admin_update_pro(message, command, revoke=False)


@router.message(Command("revoke_pro"))
async def revoke_pro_command(message: Message, command: CommandObject):
    await _admin_update_pro(message, command, revoke=True)


@router.message(Command("pro"))
async def pro_command(message: Message):
    user_lang = message.from_user.language_code if message.from_user else None
    if PRO_STARS_PRICE <= 0:
        await message.answer(get_msg(user_lang, "pro_info"), parse_mode=ParseMode.HTML)
        return
    await message.answer_invoice(
        title=get_msg(user_lang, "pro_invoice_title"),
        description=get_msg(user_lang, "pro_invoice_desc"),
        payload="pro_30d",
        currency="XTR",
        provider_token="",
        prices=[LabeledPrice(label="Pro (30d)", amount=PRO_STARS_PRICE)],
    )


@router.pre_checkout_query()
async def handle_pre_checkout(query: PreCheckoutQuery):
    ok = query.invoice_payload == "pro_30d" and PRO_STARS_PRICE > 0
    await query.answer(ok=ok, error_message=None if ok else "Unavailable")


@router.message(F.successful_payment)
async def handle_successful_payment(message: Message):
    if not message.from_user or not message.successful_payment:
        return
    user_lang = message.from_user.language_code
    payment = message.successful_payment
    if (
        payment.invoice_payload != "pro_30d"
        or payment.currency != "XTR"
        or PRO_STARS_PRICE <= 0
        or payment.total_amount < PRO_STARS_PRICE
    ):
        logger.warning(
            "Ignoring unexpected Stars payment (currency=%s amount=%s)",
            payment.currency, payment.total_amount,
        )
        return
    payment_id = payment.telegram_payment_charge_id or "stars"
    payload = {
        "telegram_user": _telegram_user_dict(message.from_user),
        "days": 30,
        "payment_id": payment_id,
    }
    backoffs = (1.0, 2.0)
    for attempt in range(3):
        try:
            status_code, body = await _post_backend_signed("/api/v1/bot/billing/activate-pro", payload, timeout_s=15.0)
            if status_code == 200:
                parsed = _parse_json_dict(body) or {}
                until = str(parsed.get("pro_until") or "")[:10]
                await message.answer(get_msg(user_lang, "pro_activated").format(until=until), parse_mode=ParseMode.HTML)
                return
            if status_code < 500:
                break
        except Exception as exc:
            logger.warning("Failed to activate Pro after Stars payment attempt %d (%s)", attempt + 1, type(exc).__name__)
        if attempt < len(backoffs):
            await asyncio.sleep(backoffs[attempt])

    logger.error(
        "Stars payment activation exhausted retries for telegram_id=%s payment_id=%s",
        message.from_user.id,
        payment_id,
    )
    await message.answer(get_msg(user_lang, "payment_retry_error"))


@router.message(F.text)
async def handle_text_meal(message: Message):
    if not message.from_user:
        return
    user_lang = message.from_user.language_code
    cleaned = (message.text or "").strip()
    if not cleaned or cleaned.startswith("/"):
        await _reply_hint(message, user_lang)
        return
    if len(cleaned) > _MAX_TEXT_CHARS:
        await message.answer(get_msg(user_lang, "meal_text_too_long"))
        return

    payload = {
        "telegram_user": _telegram_user_dict(message.from_user),
        "lang": resolve_lang(user_lang),
        "kind": "text",
        "text": cleaned,
    }
    try:
        status_code, body = await _post_backend_signed("/api/v1/nutrition/bot/parse", payload, timeout_s=15.0)
    except Exception as exc:
        logger.warning("Text meal parse failed (%s)", type(exc).__name__)
        await message.answer(get_msg(user_lang, "auth_server_error"))
        return

    if status_code == 429:
        await message.answer(get_msg(user_lang, "meal_rate_limited"))
        return
    if status_code != 200:
        await message.answer(get_msg(user_lang, "meal_parse_error"))
        return

    parsed = _parse_json_dict(body)
    if parsed is None:
        await message.answer(get_msg(user_lang, "meal_parse_error"))
        return

    sent = await _send_meal_draft(message, message.from_user.id, user_lang, parsed, edit_existing=False)
    if not sent:
        await _reply_hint(message, user_lang)


@router.message()
async def handle_unsupported_message(message: Message):
    user_lang = message.from_user.language_code if message.from_user else None
    await _reply_hint(message, user_lang)


@router.errors()
async def handle_router_error(event: ErrorEvent):
    logger.error("Unhandled bot error (%s)", type(event.exception).__name__)
    update = event.update
    try:
        if update.callback_query:
            user_lang = update.callback_query.from_user.language_code if update.callback_query.from_user else None
            await update.callback_query.answer(get_msg(user_lang, "auth_server_error"), show_alert=True)
        elif update.message:
            user_lang = update.message.from_user.language_code if update.message.from_user else None
            await update.message.answer(get_msg(user_lang, "auth_server_error"))
    except Exception as exc:
        logger.warning("Failed to send error fallback reply (%s)", type(exc).__name__)
    return True


async def _reminder_loop(bot: Bot):
    await asyncio.sleep(30)
    while True:
        try:
            status_code, body = await _post_backend_signed("/api/v1/nutrition/bot/reminders/due", {}, timeout_s=15.0)
            if status_code == 200:
                due = (_parse_json_dict(body) or {}).get("due") or []
                for item in due:
                    tg_id = item.get("telegram_id")
                    if not tg_id:
                        continue
                    kb = InlineKeyboardMarkup(inline_keyboard=[[
                        InlineKeyboardButton(text=get_msg("ru", "open_app_btn"), web_app=WebAppInfo(url=WEBAPP_URL)),
                    ]])
                    try:
                        await bot.send_message(tg_id, get_msg("ru", "evening_reminder"), reply_markup=kb)
                    except TelegramRetryAfter as exc:
                        wait_s = max(1, int(exc.retry_after) + 1)
                        logger.warning("Telegram flood limit during reminders; sleeping %ss", wait_s)
                        await asyncio.sleep(wait_s)
                        try:
                            await bot.send_message(tg_id, get_msg("ru", "evening_reminder"), reply_markup=kb)
                        except Exception as retry_exc:
                            logger.warning("Retry evening reminder failed for %s (%s)", tg_id, type(retry_exc).__name__)
                    except TelegramForbiddenError:
                        logger.info("User %s blocked bot; skipping evening reminder", tg_id)
                    except Exception as exc:
                        logger.warning("Failed to send evening reminder to %s (%s)", tg_id, type(exc).__name__)
                    await asyncio.sleep(0.05)
            else:
                logger.warning("Evening reminder poll failed with HTTP %s", status_code)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("Evening reminder loop error (%s)", type(exc).__name__)
        await asyncio.sleep(900)


async def main():
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
    )
    bot = Bot(BOT_TOKEN)
    dp = Dispatcher()
    dp.include_router(router)
    reminder_task = asyncio.create_task(_reminder_loop(bot))
    try:
        await dp.start_polling(bot)
    finally:
        reminder_task.cancel()
        try:
            await reminder_task
        except asyncio.CancelledError:
            pass
        await close_http_session()
        await bot.session.close()


if __name__ == "__main__":
    asyncio.run(main())
