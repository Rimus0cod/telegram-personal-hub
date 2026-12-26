"""Handler-level tests for the Telegram bot.

Skipped automatically if ``aiogram`` is not installed in the active environment.
"""

import asyncio
import json
import os
import sys
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

aiogram = pytest.importorskip("aiogram")
from aiogram.exceptions import TelegramBadRequest  # noqa: E402
from aiogram.types import Message  # noqa: E402

os.environ.setdefault("BOT_TOKEN", "test-bot-token")
os.environ.setdefault("WEBAPP_URL", "https://example.com")
os.environ.setdefault("BACKEND_INTERNAL_URL", "http://backend:8000")

import main as bot_main  # noqa: E402
from messages import get_msg  # noqa: E402


def _fake_user(uid: int = 12345, lang: str = "ru", first_name: str = "Alex"):
    return SimpleNamespace(
        id=uid,
        language_code=lang,
        first_name=first_name,
        last_name=None,
        username="alex",
    )


def _fake_message(text: str | None = None, *, user=None, document=None, voice=None, audio=None, photo=None):
    msg = SimpleNamespace(
        from_user=user or _fake_user(),
        text=text,
        document=document,
        voice=voice,
        audio=audio,
        photo=photo,
        bot=SimpleNamespace(
            get_file=AsyncMock(return_value=SimpleNamespace(file_path="path/file")),
            download_file=AsyncMock(),
        ),
        answer=AsyncMock(),
        edit_text=AsyncMock(),
        answer_invoice=AsyncMock(),
    )
    return msg


def _fake_callback(data: str, *, user=None, message=None):
    return SimpleNamespace(
        data=data,
        from_user=user or _fake_user(),
        message=message or _fake_message(),
        answer=AsyncMock(),
    )


def test_prepare_meal_draft_truncates_long_preview():
    items = [
        {
            "matched": True,
            "name": f"Очень длинное название блюда номер {i} " * 4,
            "grams": 150,
            "kcal_per_100g": 120,
            "protein_per_100g": 10,
            "carbs_per_100g": 12,
            "fat_per_100g": 3,
            "meal_type": "lunch",
        }
        for i in range(40)
    ]
    matched, water_ml, preview, total_kcal = bot_main._prepare_meal_draft(
        "ru",
        {"transcript": "Т" * 1000, "water_ml": 250, "items": items},
    )
    assert len(matched) == 40
    assert water_ml == 250
    assert total_kcal > 0
    assert len(preview) <= bot_main._MAX_PREVIEW_CHARS
    assert "<i>" in preview and "</i>" in preview
    assert "<b>" in preview and "</b>" in preview


def test_start_rejects_invalid_and_oversized_nonce():
    async def scenario():
        for bad_arg in ("auth_short", "auth_" + "a" * 50, "auth_bad!nonce"):
            msg = _fake_message()
            await bot_main.start(msg, SimpleNamespace(args=bad_arg))
            msg.answer.assert_awaited_once_with(get_msg("ru", "auth_invalid"))

        msg_ok = _fake_message()
        valid_nonce = "ValidNonce_12345"
        await bot_main.start(msg_ok, SimpleNamespace(args=f"auth_{valid_nonce}"))
        msg_ok.answer.assert_awaited_once()
        kwargs = msg_ok.answer.call_args.kwargs
        cb_data = kwargs["reply_markup"].inline_keyboard[0][0].callback_data
        assert cb_data == f"mobile_auth_approve:{valid_nonce}"
        assert len(cb_data.encode("utf-8")) <= 64

    asyncio.run(scenario())


def test_text_meal_matched_unmatched_unknown_cmd_and_too_long(monkeypatch):
    async def scenario():
        # Unknown command -> hint
        msg_cmd = _fake_message(text="/unknown_cmd")
        await bot_main.handle_text_meal(msg_cmd)
        assert msg_cmd.answer.call_args.args[0] == get_msg("ru", "meal_text_hint")

        # Too long -> meal_text_too_long
        msg_long = _fake_message(text="а" * 501)
        await bot_main.handle_text_meal(msg_long)
        msg_long.answer.assert_awaited_once_with(get_msg("ru", "meal_text_too_long"))

        # Unmatched -> hint
        monkeypatch.setattr(
            bot_main,
            "_post_backend_signed",
            AsyncMock(return_value=(200, json.dumps({"transcript": "привет", "water_ml": 0, "items": []}))),
        )
        msg_hi = _fake_message(text="привет")
        await bot_main.handle_text_meal(msg_hi)
        assert msg_hi.answer.call_args.args[0] == get_msg("ru", "meal_text_hint")

        # Matched -> preview card with buttons
        matched_payload = {
            "transcript": "200 г творога",
            "water_ml": 250,
            "meal_type": "breakfast",
            "items": [{
                "matched": True, "name": "Творог 5%", "grams": 200,
                "kcal_per_100g": 121, "protein_per_100g": 17.2,
                "carbs_per_100g": 1.8, "fat_per_100g": 5.0, "meal_type": "breakfast",
            }],
        }
        monkeypatch.setattr(
            bot_main,
            "_post_backend_signed",
            AsyncMock(return_value=(200, json.dumps(matched_payload))),
        )
        bot_main._pending_meals.clear()
        msg_food = _fake_message(text="200 г творога и стакан воды")
        await bot_main.handle_text_meal(msg_food)
        assert msg_food.answer.call_args.kwargs["reply_markup"] is not None
        assert len(bot_main._pending_meals) == 1

    asyncio.run(scenario())


def test_unsupported_document_and_sticker_get_reply():
    async def scenario():
        doc_msg = _fake_message(
            document=SimpleNamespace(file_id="f1", file_size=100, mime_type="application/pdf"),
        )
        await bot_main.handle_document_meal(doc_msg)
        doc_msg.answer.assert_awaited_once_with(get_msg("ru", "meal_unsupported_format"))

        sticker_msg = _fake_message()
        await bot_main.handle_unsupported_message(sticker_msg)
        assert sticker_msg.answer.call_args.args[0] == get_msg("ru", "meal_text_hint")

    asyncio.run(scenario())


def test_meal_callback_500_retains_draft_and_422_drops_draft(monkeypatch):
    async def scenario():
        bot_main._pending_meals.clear()
        now = time.time()
        draft = {"water_ml": 250, "items": [], "total_kcal": 0}

        # 500 retains draft
        bot_main._pending_meals["d500"] = (now + 600, 12345, draft)
        monkeypatch.setattr(bot_main, "_post_backend_signed", AsyncMock(return_value=(500, "err")))
        cb500 = _fake_callback("meal_save:d500")
        await bot_main.handle_meal_callback(cb500)
        assert "d500" in bot_main._pending_meals
        cb500.answer.assert_awaited_once_with(get_msg("ru", "auth_server_error"), show_alert=True)

        # 422 drops draft
        bot_main._pending_meals["d422"] = (now + 600, 12345, draft)
        monkeypatch.setattr(bot_main, "_post_backend_signed", AsyncMock(return_value=(422, "bad")))
        cb422 = _fake_callback("meal_save:d422")
        await bot_main.handle_meal_callback(cb422)
        assert "d422" not in bot_main._pending_meals
        cb422.answer.assert_awaited_once_with(get_msg("ru", "meal_parse_error"), show_alert=True)

        # Unknown callback always answers
        cb_unknown = _fake_callback("something:unknown")
        await bot_main.handle_unknown_callback(cb_unknown)
        cb_unknown.answer.assert_awaited_once_with(get_msg("ru", "auth_invalid_request"))

    asyncio.run(scenario())


def test_stars_payment_retries_on_503(monkeypatch):
    async def scenario():
        monkeypatch.setattr(bot_main, "PRO_STARS_PRICE", 100)
        sleep_mock = AsyncMock()
        monkeypatch.setattr(bot_main.asyncio, "sleep", sleep_mock)
        post_mock = AsyncMock(side_effect=[
            (503, "busy"),
            (200, json.dumps({"pro_until": "2027-01-25T00:00:00+00:00"})),
        ])
        monkeypatch.setattr(bot_main, "_post_backend_signed", post_mock)

        msg = _fake_message()
        msg.successful_payment = SimpleNamespace(
            invoice_payload="pro_30d",
            currency="XTR",
            total_amount=100,
            telegram_payment_charge_id="charge_1",
        )
        await bot_main.handle_successful_payment(msg)
        assert post_mock.await_count == 2
        sleep_mock.assert_awaited_once_with(1.0)
        assert "2027-01-25" in msg.answer.call_args.args[0]

    asyncio.run(scenario())


def test_safe_edit_text_handles_bad_request():
    async def scenario():
        mock_msg = SimpleNamespace(
            __class__=Message,
            edit_text=AsyncMock(side_effect=TelegramBadRequest(method=None, message="message is not modified")),
            answer=AsyncMock(),
        )
        await bot_main._safe_edit_text(mock_msg, "same")
        mock_msg.answer.assert_not_awaited()

    asyncio.run(scenario())
