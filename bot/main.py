import asyncio
import hashlib
import hmac
import json
import time
import aiohttp
from aiogram import Bot, Dispatcher, F, Router
from aiogram.filters import CommandStart, Command
from aiogram.filters.command import CommandObject
from aiogram.types import Message, CallbackQuery, InlineKeyboardMarkup, InlineKeyboardButton, WebAppInfo
from config import BACKEND_INTERNAL_URL, BOT_TOKEN, WEBAPP_URL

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
    args = (command.args or "").strip()
    if args.startswith("auth_"):
        nonce = args[5:].strip()
        if len(nonce) < 8:
            await message.answer("Invalid or expired login link. Please request a new login in Personal Hub.")
            return
        keyboard = InlineKeyboardMarkup(inline_keyboard=[
            [InlineKeyboardButton(text="✅ Confirm login to Personal Hub", callback_data=f"mobile_auth_approve:{nonce}")],
            [InlineKeyboardButton(text="❌ Cancel", callback_data=f"mobile_auth_deny:{nonce}")],
        ])
        await message.answer(
            "Confirm signing in to your Personal Hub Android app with this Telegram account?",
            reply_markup=keyboard,
        )
        return

    keyboard = InlineKeyboardMarkup(inline_keyboard=[[InlineKeyboardButton(text="Open Personal Hub", web_app=WebAppInfo(url=WEBAPP_URL))]])
    await message.answer(f"Hi {message.from_user.first_name}! Your personal space for weather, notes, tasks, and focus.", reply_markup=keyboard)


@router.callback_query(F.data.startswith("mobile_auth_approve:") | F.data.startswith("mobile_auth_deny:"))
async def handle_mobile_auth_callback(callback: CallbackQuery):
    data = callback.data or ""
    approved = data.startswith("mobile_auth_approve:")
    nonce = data.split(":", 1)[1] if ":" in data else ""
    if not nonce or callback.from_user is None:
        await callback.answer("Invalid request", show_alert=True)
        return
    try:
        status_code, _ = await _post_mobile_auth_decision(nonce, approved, callback.from_user)
    except Exception:
        await callback.answer("Server is temporarily unavailable. Try again.", show_alert=True)
        return

    if status_code == 200:
        if approved:
            await callback.message.edit_text("✅ Login confirmed! Return to the Personal Hub app on your phone.")
        else:
            await callback.message.edit_text("❌ Login cancelled.")
        await callback.answer()
    elif status_code in (404, 410):
        await callback.message.edit_text("This login request has expired. Please start again in Personal Hub.")
        await callback.answer()
    elif status_code == 409:
        await callback.message.edit_text("This login request has already been processed.")
        await callback.answer()
    else:
        await callback.answer("Could not process login request.", show_alert=True)


@router.message(Command("help"))
async def help_command(message: Message):
    await message.answer("Open your Personal Hub with /start. Use the Mini App to manage your notes, tasks, weather, and focus sessions.")


async def main():
    bot = Bot(BOT_TOKEN)
    dp = Dispatcher()
    dp.include_router(router)
    await dp.start_polling(bot)


if __name__ == "__main__":
    asyncio.run(main())
