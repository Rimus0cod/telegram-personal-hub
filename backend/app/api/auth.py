from typing import Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core import config
from app.database import get_db
from app.dependencies.auth import (
    current_user,
    upsert_telegram_user,
    validate_telegram_profile,
)
from app.models.models import User
from app.services import plans
from app.services.mobile_auth import (
    approve_or_deny_challenge,
    create_challenge,
    create_user_session,
    exchange_challenge,
    get_challenge_status,
    refresh_session,
    revoke_session_by_access_token,
    verify_bot_signature,
)

router = APIRouter(prefix="/auth", tags=["auth"])
public_router = APIRouter(prefix="/auth/mobile", tags=["mobile-auth"])


def _serialize_user(user: User, db: Session | None = None) -> dict:
    user_is_pro = plans.is_pro(user)
    ai_daily_used = plans.count_user_ai_usage_today(db, user) if db is not None else 0
    return {
        "id": user.id,
        "telegram_id": user.telegram_id,
        "username": user.username,
        "first_name": user.first_name,
        "last_name": user.last_name,
        "calorie_target": user.calorie_target,
        "protein_target": user.protein_target,
        "carbs_target": user.carbs_target,
        "fat_target": user.fat_target,
        "water_target_ml": user.water_target_ml,
        "evening_reminder_enabled": user.evening_reminder_hour is not None,
        "evening_reminder_hour": user.evening_reminder_hour,
        "is_pro": user_is_pro,
        "pro_until": user.pro_until.isoformat() if user.pro_until else None,
        "pro_enforcement_enabled": config.PRO_ENFORCEMENT_ENABLED,
        "ai_daily_used": ai_daily_used,
        "ai_daily_limit": None if (user_is_pro or not config.PRO_ENFORCEMENT_ENABLED) else config.FREE_AI_DAILY_LIMIT,
    }


@router.get("/me")
def me(db: Session = Depends(get_db), user: User = Depends(current_user)):
    return _serialize_user(user, db)


@router.post("/tma/session")
def tma_session(
    authorization: str | None = Header(default=None),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    if not authorization or not authorization.startswith("tma "):
        raise HTTPException(401, "Telegram initData required")
    access_token, refresh_token, expires_in = create_user_session(
        db,
        user=user,
        device_name="Telegram Mini App",
    )
    return {
        "access_token": access_token,
        "refresh_token": refresh_token,
        "expires_in": expires_in,
        "user": _serialize_user(user, db),
    }


class PreferencesInput(BaseModel):
    calorie_target: int = Field(ge=500, le=10000)
    protein_target: int = Field(default=120, ge=0, le=1000)
    carbs_target: int = Field(default=250, ge=0, le=1500)
    fat_target: int = Field(default=70, ge=0, le=500)
    water_target_ml: int | None = Field(default=None, ge=500, le=10000)


@router.patch("/preferences")
def update_preferences(
    payload: PreferencesInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    user.calorie_target = payload.calorie_target
    user.protein_target = payload.protein_target
    user.carbs_target = payload.carbs_target
    user.fat_target = payload.fat_target
    if payload.water_target_ml is not None:
        user.water_target_ml = payload.water_target_ml
    db.commit()
    return {
        "calorie_target": user.calorie_target,
        "protein_target": user.protein_target,
        "carbs_target": user.carbs_target,
        "fat_target": user.fat_target,
        "water_target_ml": user.water_target_ml,
    }


class ReminderInput(BaseModel):
    enabled: bool
    hour: int = Field(default=20, ge=0, le=23)
    tz_offset_min: int = Field(default=120, ge=-720, le=840)


@router.patch("/reminder")
def update_reminder(
    payload: ReminderInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    user.evening_reminder_hour = payload.hour if payload.enabled else None
    user.reminder_tz_offset_min = payload.tz_offset_min
    db.commit()
    return {
        "evening_reminder_enabled": user.evening_reminder_hour is not None,
        "evening_reminder_hour": user.evening_reminder_hour,
    }


@router.post("/mobile/logout", status_code=204)
def mobile_logout(
    authorization: str | None = Header(default=None),
    db: Session = Depends(get_db),
    _user: User = Depends(current_user),
):
    if authorization and authorization.startswith("Bearer "):
        token = authorization[7:].strip()
        if token:
            revoke_session_by_access_token(db, access_token=token)


class MobileAuthStartInput(BaseModel):
    code_challenge: str = Field(min_length=43, max_length=128)
    code_challenge_method: Literal["S256"] = "S256"
    device_name: str = Field(default="Android", max_length=120)


@public_router.post("/start")
def mobile_auth_start(payload: MobileAuthStartInput, db: Session = Depends(get_db)):
    return create_challenge(
        db,
        code_challenge=payload.code_challenge,
        device_name=payload.device_name,
    )


class BotTelegramUser(BaseModel):
    id: int
    first_name: str | None = None
    last_name: str | None = None
    username: str | None = None


class MobileAuthApproveInput(BaseModel):
    nonce: str = Field(min_length=8, max_length=128)
    approved: bool = True
    telegram_user: BotTelegramUser | None = None


@public_router.post("/approve")
async def mobile_auth_approve(
    request: Request,
    db: Session = Depends(get_db),
    x_bot_timestamp: str | None = Header(default=None),
    x_bot_signature: str | None = Header(default=None),
):
    raw_body = await request.body()
    verify_bot_signature(x_bot_timestamp, x_bot_signature, raw_body)
    try:
        payload = MobileAuthApproveInput.model_validate_json(raw_body)
    except Exception:
        raise HTTPException(422, "Invalid approval payload") from None

    def _approve() -> str:
        user: User | None = None
        if payload.approved:
            if payload.telegram_user is None:
                raise HTTPException(422, "telegram_user is required when approved")
            profile = validate_telegram_profile(payload.telegram_user.model_dump())
            user = upsert_telegram_user(db, profile)

        return approve_or_deny_challenge(
            db,
            nonce=payload.nonce,
            approved=payload.approved,
            user=user,
        )

    status = await run_in_threadpool(_approve)
    return {"status": status}


@public_router.get("/status/{challenge_id}")
def mobile_auth_status(challenge_id: str, db: Session = Depends(get_db)):
    return {"status": get_challenge_status(db, challenge_id)}


class MobileAuthExchangeInput(BaseModel):
    challenge_id: str = Field(min_length=8, max_length=128)
    code_verifier: str = Field(min_length=43, max_length=128)


@public_router.post("/exchange")
def mobile_auth_exchange(payload: MobileAuthExchangeInput, db: Session = Depends(get_db)):
    user, access_token, refresh_token, expires_in = exchange_challenge(
        db,
        challenge_id=payload.challenge_id,
        code_verifier=payload.code_verifier,
    )
    return {
        "access_token": access_token,
        "refresh_token": refresh_token,
        "expires_in": expires_in,
        "user": _serialize_user(user),
    }


class MobileAuthRefreshInput(BaseModel):
    refresh_token: str = Field(min_length=16, max_length=256)


@public_router.post("/refresh")
def mobile_auth_refresh(payload: MobileAuthRefreshInput, db: Session = Depends(get_db)):
    user, access_token, refresh_token, expires_in = refresh_session(
        db,
        refresh_token=payload.refresh_token,
    )
    return {
        "access_token": access_token,
        "refresh_token": refresh_token,
        "expires_in": expires_in,
        "user": _serialize_user(user),
    }
