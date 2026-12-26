"""HMAC-signed bot endpoints for admin analytics, manual Pro grants, and Stars billing."""

from collections import OrderedDict
from datetime import datetime, timedelta, timezone
import threading

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field
from sqlalchemy import case, func
from sqlalchemy.orm import Session

from app.core import config
from app.database import get_db
from app.dependencies.auth import upsert_telegram_user, validate_telegram_profile
from app.models.models import (
    AiUsageEvent,
    BodyWeight,
    MealEntry,
    User,
    WaterLog,
    WorkoutSession,
)
from app.services import plans
from app.services.mobile_auth import verify_bot_signature

router = APIRouter(prefix="/bot", tags=["bot-admin"])

_MAX_SEEN_PAYMENTS = 1024
_seen_payments_lock = threading.Lock()
_seen_payments: OrderedDict[tuple[int, str], str] = OrderedDict()


class AdminStatsInput(BaseModel):
    admin_telegram_id: int


class AdminProInput(BaseModel):
    admin_telegram_id: int
    target_telegram_id: int
    days: int = Field(default=30, ge=0, le=3650)


class BillingTelegramUser(BaseModel):
    id: int
    first_name: str | None = None
    last_name: str | None = None
    username: str | None = None


class ActivateProInput(BaseModel):
    telegram_user: BillingTelegramUser
    days: int = Field(default=30, ge=1, le=365)
    payment_id: str = Field(min_length=1, max_length=256)


def _require_admin(admin_telegram_id: int) -> None:
    if admin_telegram_id not in config.ADMIN_TELEGRAM_IDS:
        raise HTTPException(403, "Admin access required")


def _as_utc(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _compute_admin_stats(db: Session) -> dict:
    now_utc = datetime.now(timezone.utc)
    since_24h = now_utc - timedelta(hours=24)
    since_7d = now_utc - timedelta(days=7)
    day_24h = now_utc.date().isoformat()
    day_7d = (now_utc - timedelta(days=6)).date().isoformat()

    user_stats = db.query(
        func.count(User.id),
        func.coalesce(func.sum(case((User.created_at >= since_24h, 1), else_=0)), 0),
        func.coalesce(func.sum(case((User.created_at >= since_7d, 1), else_=0)), 0),
        func.coalesce(
            func.sum(case(((User.pro_until.is_not(None)) & (User.pro_until > now_utc), 1), else_=0)),
            0,
        ),
    ).one()

    meal_stats = db.query(
        func.count(MealEntry.id),
        func.coalesce(func.sum(case((MealEntry.day >= day_24h, 1), else_=0)), 0),
        func.coalesce(func.sum(case((MealEntry.day >= day_7d, 1), else_=0)), 0),
    ).one()

    workout_stats = (
        db.query(
            func.count(WorkoutSession.id),
            func.coalesce(func.sum(case((WorkoutSession.finished_at >= since_24h, 1), else_=0)), 0),
            func.coalesce(func.sum(case((WorkoutSession.finished_at >= since_7d, 1), else_=0)), 0),
        )
        .filter(WorkoutSession.status == "completed")
        .one()
    )

    ai_stats = db.query(
        func.count(AiUsageEvent.id),
        func.coalesce(func.sum(case((AiUsageEvent.created_at >= since_24h, 1), else_=0)), 0),
        func.coalesce(func.sum(case((AiUsageEvent.created_at >= since_7d, 1), else_=0)), 0),
    ).one()

    # Single-pass active user computation over the 7-day window.
    dau_ids: set[int] = set()
    wau_ids: set[int] = set()
    for uid, day_val in (
        db.query(MealEntry.user_id, MealEntry.day)
        .filter(MealEntry.day >= day_7d)
        .distinct()
        .all()
    ):
        wau_ids.add(uid)
        if day_val >= day_24h:
            dau_ids.add(uid)
    for uid, day_val in (
        db.query(WaterLog.user_id, WaterLog.day)
        .filter(WaterLog.day >= day_7d, WaterLog.ml > 0)
        .distinct()
        .all()
    ):
        wau_ids.add(uid)
        if day_val >= day_24h:
            dau_ids.add(uid)
    for uid, day_val in (
        db.query(BodyWeight.user_id, BodyWeight.day)
        .filter(BodyWeight.day >= day_7d)
        .distinct()
        .all()
    ):
        wau_ids.add(uid)
        if day_val >= day_24h:
            dau_ids.add(uid)
    for uid, finished_at in (
        db.query(WorkoutSession.user_id, WorkoutSession.finished_at)
        .filter(
            WorkoutSession.status == "completed",
            WorkoutSession.finished_at.is_not(None),
            WorkoutSession.finished_at >= since_7d,
        )
        .all()
    ):
        wau_ids.add(uid)
        if _as_utc(finished_at) >= since_24h:
            dau_ids.add(uid)

    return {
        "total_users": int(user_stats[0] or 0),
        "new_users_24h": int(user_stats[1] or 0),
        "new_users_7d": int(user_stats[2] or 0),
        "dau_24h": len(dau_ids),
        "wau_7d": len(wau_ids),
        "meals_total": int(meal_stats[0] or 0),
        "meals_24h": int(meal_stats[1] or 0),
        "meals_7d": int(meal_stats[2] or 0),
        "workouts_total": int(workout_stats[0] or 0),
        "workouts_24h": int(workout_stats[1] or 0),
        "workouts_7d": int(workout_stats[2] or 0),
        "ai_requests_total": int(ai_stats[0] or 0),
        "ai_requests_24h": int(ai_stats[1] or 0),
        "ai_requests_7d": int(ai_stats[2] or 0),
        "pro_active_users": int(user_stats[3] or 0),
        "pro_enforcement_enabled": config.PRO_ENFORCEMENT_ENABLED,
    }


@router.post("/admin/stats")
async def bot_admin_stats(
    request: Request,
    db: Session = Depends(get_db),
    x_bot_timestamp: str | None = Header(default=None),
    x_bot_signature: str | None = Header(default=None),
):
    raw_body = await request.body()
    verify_bot_signature(x_bot_timestamp, x_bot_signature, raw_body)
    try:
        payload = AdminStatsInput.model_validate_json(raw_body)
    except Exception:
        raise HTTPException(422, "Invalid admin stats payload") from None
    _require_admin(payload.admin_telegram_id)
    return await run_in_threadpool(_compute_admin_stats, db)


@router.post("/admin/pro")
async def bot_admin_set_pro(
    request: Request,
    db: Session = Depends(get_db),
    x_bot_timestamp: str | None = Header(default=None),
    x_bot_signature: str | None = Header(default=None),
):
    raw_body = await request.body()
    verify_bot_signature(x_bot_timestamp, x_bot_signature, raw_body)
    try:
        payload = AdminProInput.model_validate_json(raw_body)
    except Exception:
        raise HTTPException(422, "Invalid admin pro payload") from None
    _require_admin(payload.admin_telegram_id)

    def _update_pro() -> dict:
        target = db.query(User).filter(User.telegram_id == payload.target_telegram_id).first()
        if target is None:
            raise HTTPException(404, "User not found")
        plans.extend_pro(target, payload.days)
        db.commit()
        return {
            "telegram_id": target.telegram_id,
            "is_pro": plans.is_pro(target),
            "pro_until": target.pro_until.isoformat() if target.pro_until else None,
        }

    return await run_in_threadpool(_update_pro)


@router.post("/billing/activate-pro")
async def bot_activate_pro(
    request: Request,
    db: Session = Depends(get_db),
    x_bot_timestamp: str | None = Header(default=None),
    x_bot_signature: str | None = Header(default=None),
):
    raw_body = await request.body()
    verify_bot_signature(x_bot_timestamp, x_bot_signature, raw_body)
    try:
        payload = ActivateProInput.model_validate_json(raw_body)
    except Exception:
        raise HTTPException(422, "Invalid billing payload") from None

    profile = validate_telegram_profile(payload.telegram_user.model_dump())

    def _activate() -> dict:
        user = upsert_telegram_user(db, profile)
        dedup_key = (user.id, payload.payment_id)
        with _seen_payments_lock:
            cached_until = _seen_payments.get(dedup_key)
            if cached_until is not None:
                _seen_payments.move_to_end(dedup_key)
                return {
                    "telegram_id": user.telegram_id,
                    "is_pro": True,
                    "pro_until": cached_until,
                }
        plans.extend_pro(user, payload.days)
        db.commit()
        pro_until_iso = user.pro_until.isoformat() if user.pro_until else None
        if pro_until_iso is not None:
            with _seen_payments_lock:
                _seen_payments[dedup_key] = pro_until_iso
                _seen_payments.move_to_end(dedup_key)
                while len(_seen_payments) > _MAX_SEEN_PAYMENTS:
                    _seen_payments.popitem(last=False)
        return {
            "telegram_id": user.telegram_id,
            "is_pro": True,
            "pro_until": pro_until_iso,
        }

    return await run_in_threadpool(_activate)
