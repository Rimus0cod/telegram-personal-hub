"""Tests for /nutrition/photo-parse and bot-signed /nutrition/bot/{parse,log}."""
import base64
from datetime import datetime, timezone
import hashlib
import hmac
import json
import time

from app.core import config
from app.models.models import MealEntry, WaterLog
from app.services import voice_gemini
from app.services.voice_gemini import FoodMention, VoiceExtraction


def _signed_headers(raw_body: bytes, token: str = "test-bot-token") -> dict[str, str]:
    ts = str(int(time.time()))
    sig = hmac.new(token.encode("utf-8"), f"{ts}.".encode("utf-8") + raw_body, hashlib.sha256).hexdigest()
    return {
        "Content-Type": "application/json",
        "X-Bot-Timestamp": ts,
        "X-Bot-Signature": sig,
    }


def test_photo_parse_validation_and_mocked_extraction(api, monkeypatch):
    # Unsupported MIME
    r = api.client.post(
        "/api/v1/nutrition/photo-parse?lang=ru",
        content=b"not-an-image",
        headers={"Content-Type": "text/plain"},
    )
    assert r.status_code == 415

    # Empty image
    r = api.client.post(
        "/api/v1/nutrition/photo-parse?lang=ru",
        content=b"",
        headers={"Content-Type": "image/jpeg"},
    )
    assert r.status_code == 400

    # Mock Gemini extraction
    monkeypatch.setattr(voice_gemini, "available", lambda: True)

    async def fake_within_budget(_user_id: int) -> bool:
        return True

    async def fake_extract_image(image: bytes, content_type: str, lang: str = "ru"):
        assert image == b"\xff\xd8\xff\xe0test"
        assert content_type == "image/jpeg"
        assert lang == "ru"
        return VoiceExtraction(
            transcript="Яблоко и вода",
            water_ml=250,
            items=[FoodMention(name="Яблоко", quantity=150, unit="g", meal_type=None)],
        )

    monkeypatch.setattr(voice_gemini, "within_budget", fake_within_budget)
    monkeypatch.setattr(voice_gemini, "extract_from_image", fake_extract_image)

    r = api.client.post(
        "/api/v1/nutrition/photo-parse?lang=ru",
        content=b"\xff\xd8\xff\xe0test",
        headers={"Content-Type": "image/jpeg"},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["provider"] == "gemini"
    assert body["transcript"] == "Яблоко и вода"
    assert body["water_ml"] == 250
    assert len(body["items"]) == 1


def test_bot_parse_and_log_hmac_and_isolation(api, monkeypatch):
    monkeypatch.setattr(config, "BOT_TOKEN", "test-bot-token")
    monkeypatch.setattr(voice_gemini, "available", lambda: True)

    async def fake_within_budget(_user_id: int) -> bool:
        return True

    async def fake_extract_image(_image: bytes, _content_type: str, lang: str = "ru"):
        return VoiceExtraction(
            transcript="Банан",
            water_ml=200,
            items=[FoodMention(name="Банан", quantity=120, unit="g", meal_type="snack")],
        )

    monkeypatch.setattr(voice_gemini, "within_budget", fake_within_budget)
    monkeypatch.setattr(voice_gemini, "extract_from_image", fake_extract_image)

    parse_payload = {
        "telegram_user": {"id": api.user1.telegram_id, "first_name": "One"},
        "lang": "ru",
        "kind": "photo",
        "content_type": "image/jpeg",
        "data_b64": base64.b64encode(b"\xff\xd8\xff\xe0img").decode("ascii"),
    }
    raw_parse = json.dumps(parse_payload, separators=(",", ":")).encode("utf-8")

    # Bad signature rejected
    bad = api.client.post(
        "/api/v1/nutrition/bot/parse",
        content=raw_parse,
        headers={"Content-Type": "application/json", "X-Bot-Timestamp": str(int(time.time())), "X-Bot-Signature": "bad"},
    )
    assert bad.status_code == 401

    ok = api.client.post("/api/v1/nutrition/bot/parse", content=raw_parse, headers=_signed_headers(raw_parse))
    assert ok.status_code == 200
    assert ok.json()["provider"] == "gemini"
    assert ok.json()["water_ml"] == 200

    today = datetime.now(timezone.utc).date().isoformat()
    log_payload = {
        "telegram_user": {"id": api.user1.telegram_id, "first_name": "One"},
        "day": today,
        "water_ml": 250,
        "items": [
            {
                "name": "Банан",
                "meal_type": "snack",
                "grams": 120,
                "calories": 107,
                "protein": 1.3,
                "carbs": 27.4,
                "fat": 0.4,
            }
        ],
    }
    raw_log = json.dumps(log_payload, separators=(",", ":")).encode("utf-8")
    logged = api.client.post("/api/v1/nutrition/bot/log", content=raw_log, headers=_signed_headers(raw_log))
    assert logged.status_code == 200
    assert logged.json() == {"logged_meals": 1, "water_ml": 250}

    db = api.Session()
    try:
        u1_meals = db.query(MealEntry).filter_by(user_id=api.user1.id, day=today).all()
        u2_meals = db.query(MealEntry).filter_by(user_id=api.user2.id, day=today).all()
        assert len(u1_meals) == 1 and u1_meals[0].calories == 107
        assert u2_meals == []
        u1_water = db.query(WaterLog).filter_by(user_id=api.user1.id, day=today).first()
        u2_water = db.query(WaterLog).filter_by(user_id=api.user2.id, day=today).first()
        assert u1_water is not None and u1_water.ml == 250
        assert u2_water is None
    finally:
        db.close()


def test_evening_reminder_toggle_and_due_dedup(api, monkeypatch):
    from datetime import timedelta

    monkeypatch.setattr(config, "BOT_TOKEN", "test-bot-token")
    now_utc = datetime.now(timezone.utc)
    local_hour = (now_utc + timedelta(minutes=120)).hour
    local_day = (now_utc + timedelta(minutes=120)).date().isoformat()

    # Enable reminder for user1 at current local hour
    api.holder["user"] = api.user1
    r = api.client.patch(
        "/api/v1/auth/reminder",
        json={"enabled": True, "hour": local_hour, "tz_offset_min": 120},
    )
    assert r.status_code == 200
    assert r.json() == {"evening_reminder_enabled": True, "evening_reminder_hour": local_hour}

    # Enable reminder for user2 at current local hour, but log a meal today
    api.holder["user"] = api.user2
    r2 = api.client.patch(
        "/api/v1/auth/reminder",
        json={"enabled": True, "hour": local_hour, "tz_offset_min": 120},
    )
    assert r2.status_code == 200
    db = api.Session()
    try:
        db.add(
            MealEntry(
                user_id=api.user2.id,
                day=local_day,
                meal_type="breakfast",
                name="Oats",
                calories=300,
                protein=10.0,
                carbs=50.0,
                fat=6.0,
            )
        )
        db.commit()
    finally:
        db.close()

    raw_due = b"{}"
    due1 = api.client.post("/api/v1/nutrition/bot/reminders/due", content=raw_due, headers=_signed_headers(raw_due))
    assert due1.status_code == 200
    assert [u["telegram_id"] for u in due1.json()["due"]] == [api.user1.telegram_id]

    # Second poll on the same day must not double-send
    due2 = api.client.post("/api/v1/nutrition/bot/reminders/due", content=raw_due, headers=_signed_headers(raw_due))
    assert due2.status_code == 200
    assert due2.json()["due"] == []


def test_bot_log_defaults_to_user_local_day(api, monkeypatch):
    from datetime import timedelta

    monkeypatch.setattr(config, "BOT_TOKEN", "test-bot-token")
    # Pick an extreme offset so local day differs from UTC day when near midnight,
    # or always matches now_utc + reminder_tz_offset_min.
    offset_min = 840  # UTC+14
    expected_day = (datetime.now(timezone.utc) + timedelta(minutes=offset_min)).date().isoformat()

    api.holder["user"] = api.user1
    r = api.client.patch(
        "/api/v1/auth/reminder",
        json={"enabled": True, "hour": 20, "tz_offset_min": offset_min},
    )
    assert r.status_code == 200

    log_payload = {
        "telegram_user": {"id": api.user1.telegram_id, "first_name": "One"},
        "water_ml": 300,
        "items": [],
    }
    raw_log = json.dumps(log_payload, separators=(",", ":")).encode("utf-8")
    logged = api.client.post("/api/v1/nutrition/bot/log", content=raw_log, headers=_signed_headers(raw_log))
    assert logged.status_code == 200
    assert logged.json() == {"logged_meals": 0, "water_ml": 300}

    db = api.Session()
    try:
        water = db.query(WaterLog).filter_by(user_id=api.user1.id, day=expected_day).first()
        assert water is not None and water.ml == 300
    finally:
        db.close()


def test_evening_reminder_skips_water_and_completed_workout(api, monkeypatch):
    from datetime import timedelta
    from app.models.models import WorkoutSession

    monkeypatch.setattr(config, "BOT_TOKEN", "test-bot-token")
    now_utc = datetime.now(timezone.utc)
    local_now = now_utc + timedelta(minutes=120)
    local_hour = local_now.hour
    local_day = local_now.date().isoformat()

    api.holder["user"] = api.user1
    assert api.client.patch(
        "/api/v1/auth/reminder",
        json={"enabled": True, "hour": local_hour, "tz_offset_min": 120},
    ).status_code == 200

    api.holder["user"] = api.user2
    assert api.client.patch(
        "/api/v1/auth/reminder",
        json={"enabled": True, "hour": local_hour, "tz_offset_min": 120},
    ).status_code == 200

    db = api.Session()
    try:
        db.add(WaterLog(user_id=api.user1.id, day=local_day, ml=250))
        db.add(
            WorkoutSession(
                user_id=api.user2.id,
                name="Upper",
                status="completed",
                started_at=now_utc - timedelta(hours=1),
                finished_at=now_utc,
                duration_seconds=3600,
            )
        )
        db.commit()
    finally:
        db.close()

    raw_due = b"{}"
    due = api.client.post("/api/v1/nutrition/bot/reminders/due", content=raw_due, headers=_signed_headers(raw_due))
    assert due.status_code == 200
    assert due.json()["due"] == []


def test_bot_text_parse_isolation_and_validation(api, monkeypatch):
    from app.models.models import PersonalFood

    monkeypatch.setattr(config, "BOT_TOKEN", "test-bot-token")
    db = api.Session()
    try:
        db.add(
            PersonalFood(
                user_id=api.user1.id,
                name="Секретный батончик",
                kcal=300,
                protein=20.0,
                carbs=30.0,
                fat=10.0,
                serving_size=60,
            )
        )
        db.commit()
    finally:
        db.close()

    # Empty text rejected with 422
    empty_payload = {
        "telegram_user": {"id": api.user1.telegram_id, "first_name": "One"},
        "lang": "ru",
        "kind": "text",
        "text": "   ",
    }
    raw_empty = json.dumps(empty_payload, separators=(",", ":")).encode("utf-8")
    r_empty = api.client.post("/api/v1/nutrition/bot/parse", content=raw_empty, headers=_signed_headers(raw_empty))
    assert r_empty.status_code == 422

    # User 1 matches their private food via local text parser
    u1_payload = {
        "telegram_user": {"id": api.user1.telegram_id, "first_name": "One"},
        "lang": "ru",
        "kind": "text",
        "text": "60 г секретный батончик и стакан воды",
    }
    raw_u1 = json.dumps(u1_payload, separators=(",", ":")).encode("utf-8")
    r_u1 = api.client.post("/api/v1/nutrition/bot/parse", content=raw_u1, headers=_signed_headers(raw_u1))
    assert r_u1.status_code == 200
    body1 = r_u1.json()
    assert body1["provider"] == "local"
    assert body1["water_ml"] == 250
    assert any(item["matched"] and item["name"] == "Секретный батончик" for item in body1["items"])

    # User 2 must not match User 1's private food
    u2_payload = {
        "telegram_user": {"id": api.user2.telegram_id, "first_name": "Two"},
        "lang": "ru",
        "kind": "text",
        "text": "60 г секретный батончик",
    }
    raw_u2 = json.dumps(u2_payload, separators=(",", ":")).encode("utf-8")
    r_u2 = api.client.post("/api/v1/nutrition/bot/parse", content=raw_u2, headers=_signed_headers(raw_u2))
    assert r_u2.status_code == 200
    assert all(not item["matched"] for item in r_u2.json()["items"])


def test_bot_log_rejects_empty_payload(api, monkeypatch):
    monkeypatch.setattr(config, "BOT_TOKEN", "test-bot-token")
    payload = {
        "telegram_user": {"id": api.user1.telegram_id, "first_name": "One"},
        "water_ml": 0,
        "items": [],
    }
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    r = api.client.post("/api/v1/nutrition/bot/log", content=raw, headers=_signed_headers(raw))
    assert r.status_code == 422


def test_voice_gemini_normalizes_opus_and_xwav(monkeypatch):
    import asyncio

    seen_mimes: list[str] = []

    async def fake_call(_prompt: str, mime: str, _data: bytes, timeout_s: float = 10.0):
        seen_mimes.append(mime)
        return None

    monkeypatch.setattr(voice_gemini, "available", lambda: True)
    monkeypatch.setattr(voice_gemini, "_call_gemini", fake_call)

    asyncio.run(voice_gemini.extract(b"abc", "audio/opus; codecs=opus"))
    asyncio.run(voice_gemini.extract(b"abc", "audio/x-wav"))
    assert seen_mimes == ["audio/ogg", "audio/wav"]
