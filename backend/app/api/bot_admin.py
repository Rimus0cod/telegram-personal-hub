"""HMAC-signed bot endpoints for admin analytics, manual Pro grants, and Stars billing."""

from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, Field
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


def _active_user_ids_since(db: Session, since_utc: datetime, since_day: str) -> set[int]:
    ids: set[int] = set()
    for (uid,) in db.query(MealEntry.user_id).filter(MealEntry.day >= since_day).distinct().all():
        ids.add(uid)
    for (uid,) in (
        db.query(WaterLog.user_id)
        .filter(WaterLog.day >= since_day, WaterLog.ml > 0)
        .distinct()
        .all()
    ):
        ids.add(uid)
    for (uid,) in db.query(BodyWeight.user_id).filter(BodyWeight.day >= since_day).distinct().all():
        ids.add(uid)
    for (uid,) in (
        db.query(WorkoutSession.user_id)
        .filter(
            WorkoutSession.status == "completed",
            WorkoutSession.finished_at.is_not(None),
            WorkoutSession.finished_at >= since_utc,
        )
        .distinct()
        .all()
    ):
        ids.add(uid)
    return ids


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

    now_utc = datetime.now(timezone.utc)
    since_24h = now_utc - timedelta(hours=24)
    since_7d = now_utc - timedelta(days=7)
    day_24h = now_utc.date().isoformat()
    day_7d = (now_utc - timedelta(days=6)).date().isoformat()

    total_users = db.query(User.id).count()
    new_users_24h = db.query(User.id).filter(User.created_at >= since_24h).count()
    new_users_7d = db.query(User.id).filter(User.created_at >= since_7d).count()
    pro_active_users = (
        db.query(User.id)
        .filter(User.pro_until.is_not(None), User.pro_until > now_utc)
        .count()
    )

    dau_24h = len(_active_user_ids_since(db, since_24h, day_24h))
    wau_7d = len(_active_user_ids_since(db, since_7d, day_7d))

    meals_total = db.query(MealEntry.id).count()
    meals_24h = db.query(MealEntry.id).filter(MealEntry.day >= day_24h).count()
    meals_7d = db.query(MealEntry.id).filter(MealEntry.day >= day_7d).count()

    completed_workouts = db.query(WorkoutSession.id).filter(WorkoutSession.status == "completed")
    workouts_total = completed_workouts.count()
    workouts_24h = completed_workouts.filter(WorkoutSession.finished_at >= since_24h).count()
    workouts_7d = completed_workouts.filter(WorkoutSession.finished_at >= since_7d).count()

    ai_requests_total = db.query(AiUsageEvent.id).count()
    ai_requests_24h = db.query(AiUsageEvent.id).filter(AiUsageEvent.created_at >= since_24h).count()
    ai_requests_7d = db.query(AiUsageEvent.id).filter(AiUsageEvent.created_at >= since_7d).count()

    return {
        "total_users": total_users,
        "new_users_24h": new_users_24h,
        "new_users_7d": new_users_7d,
        "dau_24h": dau_24h,
        "wau_7d": wau_7d,
        "meals_total": meals_total,
        "meals_24h": meals_24h,
        "meals_7d": meals_7d,
        "workouts_total": workouts_total,
        "workouts_24h": workouts_24h,
        "workouts_7d": workouts_7d,
        "ai_requests_total": ai_requests_total,
        "ai_requests_24h": ai_requests_24h,
        "ai_requests_7d": ai_requests_7d,
        "pro_active_users": pro_active_users,
        "pro_enforcement_enabled": config.PRO_ENFORCEMENT_ENABLED,
    }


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
    user = upsert_telegram_user(db, profile)
    plans.extend_pro(user, payload.days)
    db.commit()
    return {
        "telegram_id": user.telegram_id,
        "is_pro": True,
        "pro_until": user.pro_until.isoformat() if user.pro_until else None,
    }
