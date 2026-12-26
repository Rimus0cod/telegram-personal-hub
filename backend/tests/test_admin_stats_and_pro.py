"""Tests for admin /stats, manual/Stars Pro activation, and Free/Pro AI gating."""
from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import json
import time

from app.core import config
from app.models.models import AiUsageEvent, MealEntry, User, WaterLog, WorkoutSession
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


def test_bot_admin_stats_auth_and_metrics(api, monkeypatch):
    monkeypatch.setattr(config, "BOT_TOKEN", "test-bot-token")
    monkeypatch.setattr(config, "ADMIN_TELEGRAM_IDS", frozenset({api.user1.telegram_id}))
    monkeypatch.setattr(config, "PRO_ENFORCEMENT_ENABLED", False)

    now_utc = datetime.now(timezone.utc)
    today_str = now_utc.date().isoformat()
    old_day_str = (now_utc - timedelta(days=10)).date().isoformat()

    db = api.Session()
    try:
        u1 = db.get(User, api.user1.id)
        u1.pro_until = now_utc + timedelta(days=15)
        db.add_all([
            MealEntry(
                user_id=api.user1.id, day=today_str, meal_type="breakfast",
                name="Oats", calories=300, protein=10.0, carbs=50.0, fat=6.0,
            ),
            MealEntry(
                user_id=api.user2.id, day=old_day_str, meal_type="lunch",
                name="Old", calories=400, protein=20.0, carbs=40.0, fat=10.0,
            ),
            WaterLog(user_id=api.user2.id, day=(now_utc - timedelta(days=3)).date().isoformat(), ml=500),
            WorkoutSession(
                user_id=api.user1.id,
                name="Push",
                status="completed",
                started_at=now_utc - timedelta(hours=2),
                finished_at=now_utc - timedelta(hours=1),
                duration_seconds=3600,
            ),
            AiUsageEvent(user_id=api.user1.id, kind="voice", created_at=now_utc - timedelta(hours=1)),
            AiUsageEvent(user_id=api.user2.id, kind="photo", created_at=now_utc - timedelta(days=3)),
        ])
        db.commit()
    finally:
        db.close()

    # Bad signature rejected
    raw_bad = json.dumps({"admin_telegram_id": api.user1.telegram_id}).encode("utf-8")
    r_bad = api.client.post(
        "/api/v1/bot/admin/stats",
        content=raw_bad,
        headers={"Content-Type": "application/json", "X-Bot-Timestamp": str(int(time.time())), "X-Bot-Signature": "nope"},
    )
    assert r_bad.status_code == 401

    # Non-admin rejected
    raw_non_admin = json.dumps({"admin_telegram_id": api.user2.telegram_id}).encode("utf-8")
    r_non = api.client.post("/api/v1/bot/admin/stats", content=raw_non_admin, headers=_signed_headers(raw_non_admin))
    assert r_non.status_code == 403

    # Admin receives accurate counts
    raw_ok = json.dumps({"admin_telegram_id": api.user1.telegram_id}).encode("utf-8")
    r_ok = api.client.post("/api/v1/bot/admin/stats", content=raw_ok, headers=_signed_headers(raw_ok))
    assert r_ok.status_code == 200
    body = r_ok.json()
    assert body["total_users"] == 2
    assert body["dau_24h"] == 1
    assert body["wau_7d"] == 2
    assert body["meals_total"] == 2
    assert body["meals_24h"] == 1
    assert body["workouts_total"] == 1
    assert body["workouts_24h"] == 1
    assert body["ai_requests_total"] == 2
    assert body["ai_requests_24h"] == 1
    assert body["ai_requests_7d"] == 2
    assert body["pro_active_users"] == 1
    assert body["pro_enforcement_enabled"] is False


def test_admin_grant_revoke_and_stars_activation(api, monkeypatch):
    monkeypatch.setattr(config, "BOT_TOKEN", "test-bot-token")
    monkeypatch.setattr(config, "ADMIN_TELEGRAM_IDS", frozenset({api.user1.telegram_id}))

    # Grant 30 days
    raw_grant = json.dumps({
        "admin_telegram_id": api.user1.telegram_id,
        "target_telegram_id": api.user2.telegram_id,
        "days": 30,
    }).encode("utf-8")
    r1 = api.client.post("/api/v1/bot/admin/pro", content=raw_grant, headers=_signed_headers(raw_grant))
    assert r1.status_code == 200 and r1.json()["is_pro"] is True
    first_until = datetime.fromisoformat(r1.json()["pro_until"])

    # Stars activation extends existing pro_until by another 30 days
    raw_stars = json.dumps({
        "telegram_user": {"id": api.user2.telegram_id, "first_name": "Two"},
        "days": 30,
        "payment_id": "stars_charge_123",
    }).encode("utf-8")
    r2 = api.client.post("/api/v1/bot/billing/activate-pro", content=raw_stars, headers=_signed_headers(raw_stars))
    assert r2.status_code == 200 and r2.json()["is_pro"] is True
    second_until = datetime.fromisoformat(r2.json()["pro_until"])
    assert (second_until - first_until).days >= 29

    # Revoke (days=0)
    raw_revoke = json.dumps({
        "admin_telegram_id": api.user1.telegram_id,
        "target_telegram_id": api.user2.telegram_id,
        "days": 0,
    }).encode("utf-8")
    r3 = api.client.post("/api/v1/bot/admin/pro", content=raw_revoke, headers=_signed_headers(raw_revoke))
    assert r3.status_code == 200
    assert r3.json()["is_pro"] is False
    assert r3.json()["pro_until"] is None


def test_pro_enforcement_gates_photo_and_exposes_me_fields(api, monkeypatch):
    monkeypatch.setattr(voice_gemini, "available", lambda: True)

    async def fake_within_budget(_user_id: int) -> bool:
        return True

    async def fake_extract_image(_image: bytes, _content_type: str, lang: str = "ru"):
        return VoiceExtraction(
            transcript="Яблоко",
            water_ml=0,
            items=[FoodMention(name="Яблоко", quantity=150, unit="g", meal_type=None)],
        )

    monkeypatch.setattr(voice_gemini, "within_budget", fake_within_budget)
    monkeypatch.setattr(voice_gemini, "extract_from_image", fake_extract_image)

    # Enforcement OFF: Free user can use photo-parse
    monkeypatch.setattr(config, "PRO_ENFORCEMENT_ENABLED", False)
    api.holder["user"] = api.user1
    r_off = api.client.post(
        "/api/v1/nutrition/photo-parse?lang=ru",
        content=b"\xff\xd8\xff\xe0img",
        headers={"Content-Type": "image/jpeg"},
    )
    assert r_off.status_code == 200

    # Enforcement ON: Free user gets 402
    monkeypatch.setattr(config, "PRO_ENFORCEMENT_ENABLED", True)
    monkeypatch.setattr(config, "FREE_AI_DAILY_LIMIT", 3)
    me_free = api.client.get("/api/v1/auth/me").json()
    assert me_free["is_pro"] is False
    assert me_free["pro_enforcement_enabled"] is True
    assert me_free["ai_daily_used"] == 1
    assert me_free["ai_daily_limit"] == 3

    r_blocked = api.client.post(
        "/api/v1/nutrition/photo-parse?lang=ru",
        content=b"\xff\xd8\xff\xe0img",
        headers={"Content-Type": "image/jpeg"},
    )
    assert r_blocked.status_code == 402

    # Grant Pro to user1 -> allowed
    db = api.Session()
    try:
        u1 = db.get(User, api.user1.id)
        u1.pro_until = datetime.now(timezone.utc) + timedelta(days=10)
        db.commit()
        db.refresh(u1)
        api.holder["user"] = u1
    finally:
        db.close()

    me_pro = api.client.get("/api/v1/auth/me").json()
    assert me_pro["is_pro"] is True
    assert me_pro["ai_daily_limit"] is None

    r_pro = api.client.post(
        "/api/v1/nutrition/photo-parse?lang=ru",
        content=b"\xff\xd8\xff\xe0img",
        headers={"Content-Type": "image/jpeg"},
    )
    assert r_pro.status_code == 200


def test_stars_activate_pro_is_idempotent_for_duplicate_payment_id(api, monkeypatch):
    monkeypatch.setattr(config, "BOT_TOKEN", "test-bot-token")
    payment_id = "stars_idem_charge_999"
    payload = {
        "telegram_user": {"id": api.user2.telegram_id, "first_name": "Two"},
        "days": 30,
        "payment_id": payment_id,
    }
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")

    r1 = api.client.post("/api/v1/bot/billing/activate-pro", content=raw, headers=_signed_headers(raw))
    assert r1.status_code == 200
    first_until = r1.json()["pro_until"]

    # Duplicate retry with the same payment_id must not double-extend pro_until.
    r2 = api.client.post("/api/v1/bot/billing/activate-pro", content=raw, headers=_signed_headers(raw))
    assert r2.status_code == 200
    assert r2.json()["pro_until"] == first_until

    # A different payment_id does extend pro_until.
    payload["payment_id"] = "stars_idem_charge_1000"
    raw2 = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    r3 = api.client.post("/api/v1/bot/billing/activate-pro", content=raw2, headers=_signed_headers(raw2))
    assert r3.status_code == 200
    assert datetime.fromisoformat(r3.json()["pro_until"]) > datetime.fromisoformat(first_until)
