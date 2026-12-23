import asyncio
import hashlib
import hmac
import html
import json
import time
import aiohttp
from aiogram import Bot, Dispatcher, F, Router
from aiogram.enums import ParseMode
from aiogram.filters import CommandStart, Command
from aiogram.filters.command import CommandObject
from aiogram.types import Message, CallbackQuery, InlineKeyboardMarkup, InlineKeyboardButton, WebAppInfo
from config import ANDROID_APK_URL, BACKEND_INTERNAL_URL, BOT_TOKEN, WEBAPP_URL
from messages import format_welcome, get_msg

router = Router()


async def _post_mobile_auth_decision(nonce: str, approved: bool, user) -> tuple[int, str]:
    payload = {
        "nonce": nonce,
        "approved": approved,
        "telegram_user": {
            "id": user.id,
            "first_name": user.first_name,
            "last_name": user.last_name,
            "username": user.username,
        } if approved else None,
    }
    raw_body = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    ts = str(int(time.time()))
    sig = hmac.new(BOT_TOKEN.encode("utf-8"), f"{ts}.".encode("utf-8") + raw_body, hashlib.sha256).hexdigest()
    headers = {
        "Content-Type": "application/json",
        "X-Bot-Timestamp": ts,
        "X-Bot-Signature": sig,
    }
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=10)) as session:
        async with session.post(f"{BACKEND_INTERNAL_URL}/api/v1/auth/mobile/approve", data=raw_body, headers=headers) as resp:
            text = await resp.text()
            return resp.status, text


@router.message(CommandStart())
async def start(message: Message, command: CommandObject):
    user_lang = message.from_user.language_code if message.from_user else None
    args = (command.args or "").strip()
    if args.startswith("auth_"):
        nonce = args[5:].strip()
        if len(nonce) < 8:
            await message.answer(get_msg(user_lang, "auth_invalid"))
            return
        keyboard = InlineKeyboardMarkup(inline_keyboard=[
            [InlineKeyboardButton(text=get_msg(user_lang, "auth_confirm_btn"), callback_data=f"mobile_auth_approve:{nonce}")],
            [InlineKeyboardButton(text=get_msg(user_lang, "auth_cancel_btn"), callback_data=f"mobile_auth_deny:{nonce}")],
        ])
        await message.answer(get_msg(user_lang, "auth_prompt"), reply_markup=keyboard)
        return

    rows = [[InlineKeyboardButton(text=get_msg(user_lang, "open_app_btn"), web_app=WebAppInfo(url=WEBAPP_URL))]]
    if ANDROID_APK_URL.startswith(("https://", "http://")):
        rows.append([InlineKeyboardButton(text=get_msg(user_lang, "android_apk_btn"), url=ANDROID_APK_URL)])
    keyboard = InlineKeyboardMarkup(inline_keyboard=rows)
    first_name = html.escape(message.from_user.first_name) if message.from_user and message.from_user.first_name else None
    await message.answer(
        format_welcome(user_lang, first_name),
        reply_markup=keyboard,
        parse_mode=ParseMode.HTML,
    )


@router.callback_query(F.data.startswith("mobile_auth_approve:") | F.data.startswith("mobile_auth_deny:"))
async def handle_mobile_auth_callback(callback: CallbackQuery):
    user_lang = callback.from_user.language_code if callback.from_user else None
    data = callback.data or ""
    approved = data.startswith("mobile_auth_approve:")
    nonce = data.split(":", 1)[1] if ":" in data else ""
    if not nonce or callback.from_user is None:
        await callback.answer(get_msg(user_lang, "auth_invalid_request"), show_alert=True)
        return
    try:
        status_code, _ = await _post_mobile_auth_decision(nonce, approved, callback.from_user)
    except Exception:
        await callback.answer(get_msg(user_lang, "auth_server_error"), show_alert=True)
        return

    if status_code == 200:
        if callback.message:
            if approved:
                await callback.message.edit_text(get_msg(user_lang, "auth_confirmed"))
            else:
                await callback.message.edit_text(get_msg(user_lang, "auth_cancelled"))
        await callback.answer()
    elif status_code in (404, 410):
        if callback.message:
            await callback.message.edit_text(get_msg(user_lang, "auth_expired"))
        await callback.answer()
    elif status_code == 409:
        if callback.message:
            await callback.message.edit_text(get_msg(user_lang, "auth_already_processed"))
        await callback.answer()
    else:
        await callback.answer(get_msg(user_lang, "auth_failed"), show_alert=True)


@router.message(Command("help"))
async def help_command(message: Message):
    user_lang = message.from_user.language_code if message.from_user else None
    await message.answer(get_msg(user_lang, "help"))


async def main():
    bot = Bot(BOT_TOKEN)
    dp = Dispatcher()
    dp.include_router(router)
    await dp.start_polling(bot)


if __name__ == "__main__":
    asyncio.run(main())
