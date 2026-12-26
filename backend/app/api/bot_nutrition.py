import base64
from datetime import date, datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.api.nutrition import (
    ALLOWED_IMAGE_MIMES,
    MAX_PHOTO_BYTES,
    run_gemini_extraction,
)
from app.database import get_db
from app.dependencies.auth import upsert_telegram_user, validate_telegram_profile
from app.models.models import MealEntry, User, WaterLog, WorkoutSession
from app.services import plans, voice_gemini
from app.services.mobile_auth import verify_bot_signature
from app.services.voice_nutrition import (
    MAX_AUDIO_BYTES,
    parse_nutrition_text,
    transcribe_audio,
)

router = APIRouter(prefix="/nutrition/bot", tags=["nutrition-bot"])


class BotTelegramUser(BaseModel):
    id: int
    first_name: str | None = None
    last_name: str | None = None
    username: str | None = None


class BotParseInput(BaseModel):
    telegram_user: BotTelegramUser
    lang: Literal["ru", "uk", "en"] = "ru"
    kind: Literal["voice", "photo", "text"]
    content_type: str = Field(default="text/plain", min_length=1, max_length=64)
    data_b64: str | None = Field(default=None, max_length=7_000_000)
    text: str | None = Field(default=None, max_length=500)


class BotMealItem(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    meal_type: Literal["breakfast", "lunch", "dinner", "snack"] = "snack"
    grams: int = Field(ge=1, le=10000)
    calories: int = Field(ge=0, le=20000)
    protein: float | None = Field(default=None, ge=0, le=2000)
    carbs: float | None = Field(default=None, ge=0, le=3000)
    fat: float | None = Field(default=None, ge=0, le=2000)


class BotLogInput(BaseModel):
    telegram_user: BotTelegramUser
    day: date | None = None
    water_ml: int = Field(default=0, ge=0, le=5000)
    items: list[BotMealItem] = Field(default_factory=list, max_length=25)


@router.post("/parse")
async def bot_parse_meal(
    request: Request,
    db: Session = Depends(get_db),
    x_bot_timestamp: str | None = Header(default=None),
    x_bot_signature: str | None = Header(default=None),
):
    raw_body = await request.body()
    verify_bot_signature(x_bot_timestamp, x_bot_signature, raw_body)
    try:
        payload = BotParseInput.model_validate_json(raw_body)
    except Exception:
        raise HTTPException(422, "Invalid bot parse payload") from None

    profile = validate_telegram_profile(payload.telegram_user.model_dump())
    user = await run_in_threadpool(upsert_telegram_user, db, profile)

    if payload.kind == "text":
        cleaned_text = (payload.text or "").strip()
        if not cleaned_text:
            raise HTTPException(422, "Text payload must not be empty")
        result = await run_in_threadpool(
            parse_nutrition_text, db, user, cleaned_text, payload.lang,
        )
        return {**result, "provider": "local"}

    if not payload.data_b64:
        raise HTTPException(422, "Media payload is required")
    try:
        media = base64.b64decode(payload.data_b64, validate=True)
    except ValueError:
        raise HTTPException(422, "Invalid base64 media payload") from None

    max_size = MAX_AUDIO_BYTES if payload.kind == "voice" else MAX_PHOTO_BYTES
    if not media:
        raise HTTPException(400, "Empty media payload")
    if len(media) > max_size:
        raise HTTPException(413, "Media payload too large")

    feature = "bot_photo" if payload.kind == "photo" else "bot_voice"
    allowed, _ = await run_in_threadpool(plans.check_ai_access, db, user, feature)
    if not allowed:
        raise HTTPException(402, "Pro subscription required")

    bind = db.get_bind()
    await run_in_threadpool(db.close)

    if payload.kind == "photo":
        mime = payload.content_type.partition(";")[0].strip().lower()
        if mime not in ALLOWED_IMAGE_MIMES:
            raise HTTPException(415, "Unsupported image content type")
        if not voice_gemini.available():
            raise HTTPException(503, "Photo recognition is unavailable")
        if not await voice_gemini.within_budget(user.id):
            raise HTTPException(429, "AI recognition limit reached")
        parsed, _, _ = await run_gemini_extraction(
            db, bind, user, payload.lang, voice_gemini.extract_from_image, media, mime, payload.lang,
        )
        if parsed:
            await run_in_threadpool(plans.record_ai_usage, db, user.id, "bot_photo")
            return parsed
        return {"transcript": "", "meal_type": None, "water_ml": 0, "items": [], "provider": "gemini"}

    if voice_gemini.available() and await voice_gemini.within_budget(user.id):
        parsed, _, _ = await run_gemini_extraction(
            db, bind, user, payload.lang, voice_gemini.extract, media, payload.content_type, payload.lang,
        )
        if parsed:
            await run_in_threadpool(plans.record_ai_usage, db, user.id, "bot_voice")
            return parsed

    transcript = await run_in_threadpool(transcribe_audio, media, payload.content_type, lang=payload.lang)
    if not transcript:
        return {"transcript": "", "meal_type": None, "water_ml": 0, "items": [], "provider": "whisper"}
    result = await run_in_threadpool(parse_nutrition_text, db, user, transcript, payload.lang)
    return {**result, "provider": "whisper"}


@router.post("/log")
async def bot_log_meal(
    request: Request,
    db: Session = Depends(get_db),
    x_bot_timestamp: str | None = Header(default=None),
    x_bot_signature: str | None = Header(default=None),
):
    raw_body = await request.body()
    verify_bot_signature(x_bot_timestamp, x_bot_signature, raw_body)
    try:
        payload = BotLogInput.model_validate_json(raw_body)
    except Exception:
        raise HTTPException(422, "Invalid bot log payload") from None

    if not payload.items and payload.water_ml <= 0:
        raise HTTPException(422, "Nothing to log")

    profile = validate_telegram_profile(payload.telegram_user.model_dump())

    def _do_log() -> dict:
        user = upsert_telegram_user(db, profile)
        now_utc = datetime.now(timezone.utc)
        if payload.day is None:
            target_day = (now_utc + timedelta(minutes=user.reminder_tz_offset_min)).date()
        else:
            max_day = (now_utc + timedelta(hours=14)).date()
            if not date(1900, 1, 1) <= payload.day <= max_day:
                raise HTTPException(422, "Invalid date")
            target_day = payload.day
        day_str = target_day.isoformat()

        for item in payload.items:
            db.add(
                MealEntry(
                    user_id=user.id,
                    day=day_str,
                    meal_type=item.meal_type,
                    name=item.name.strip(),
                    calories=item.calories,
                    protein=item.protein,
                    carbs=item.carbs,
                    fat=item.fat,
                    serving_grams=item.grams,
                    base_serving_grams=item.grams,
                    base_calories=float(item.calories),
                    base_protein=item.protein,
                    base_carbs=item.carbs,
                    base_fat=item.fat,
                )
            )

        if payload.water_ml > 0:
            row = db.query(WaterLog).filter_by(user_id=user.id, day=day_str).first()
            next_ml = max(0, min(20000, (row.ml if row else 0) + payload.water_ml))
            insert = pg_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
            stmt = insert(WaterLog).values(user_id=user.id, day=day_str, ml=next_ml)
            db.execute(stmt.on_conflict_do_update(
                index_elements=["user_id", "day"], set_={"ml": next_ml},
            ))

        db.commit()
        return {"logged_meals": len(payload.items), "water_ml": payload.water_ml}

    return await run_in_threadpool(_do_log)


@router.post("/reminders/due")
async def bot_reminders_due(
    request: Request,
    db: Session = Depends(get_db),
    x_bot_timestamp: str | None = Header(default=None),
    x_bot_signature: str | None = Header(default=None),
):
    raw_body = await request.body()
    verify_bot_signature(x_bot_timestamp, x_bot_signature, raw_body)

    def _collect_due() -> dict:
        now_utc = datetime.now(timezone.utc)
        candidates = db.query(User).filter(User.evening_reminder_hour.is_not(None)).all()
        eligible: list[tuple[User, str, datetime, datetime]] = []
        for candidate in candidates:
            local_now = now_utc + timedelta(minutes=candidate.reminder_tz_offset_min)
            if local_now.hour != candidate.evening_reminder_hour:
                continue
            local_day = local_now.date().isoformat()
            if candidate.last_reminder_day == local_day:
                continue
            local_start_utc = datetime.combine(
                local_now.date(), datetime.min.time(), tzinfo=timezone.utc,
            ) - timedelta(minutes=candidate.reminder_tz_offset_min)
            local_end_utc = local_start_utc + timedelta(days=1)
            eligible.append((candidate, local_day, local_start_utc, local_end_utc))

        if not eligible:
            return {"due": []}

        eligible_ids = [candidate.id for candidate, _, _, _ in eligible]
        eligible_days = {local_day for _, local_day, _, _ in eligible}
        min_start_utc = min(start for _, _, start, _ in eligible)
        max_end_utc = max(end for _, _, _, end in eligible)

        meal_active = set(
            db.query(MealEntry.user_id, MealEntry.day)
            .filter(MealEntry.user_id.in_(eligible_ids), MealEntry.day.in_(eligible_days))
            .all()
        )
        water_active = set(
            db.query(WaterLog.user_id, WaterLog.day)
            .filter(
                WaterLog.user_id.in_(eligible_ids),
                WaterLog.day.in_(eligible_days),
                WaterLog.ml > 0,
            )
            .all()
        )
        workout_rows = (
            db.query(WorkoutSession.user_id, WorkoutSession.finished_at)
            .filter(
                WorkoutSession.user_id.in_(eligible_ids),
                WorkoutSession.status == "completed",
                WorkoutSession.finished_at.is_not(None),
                WorkoutSession.finished_at >= min_start_utc,
                WorkoutSession.finished_at < max_end_utc,
            )
            .all()
        )
        workouts_by_user: dict[int, list[datetime]] = {}
        for user_id, finished_at in workout_rows:
            ts = finished_at if finished_at.tzinfo else finished_at.replace(tzinfo=timezone.utc)
            workouts_by_user.setdefault(user_id, []).append(ts.astimezone(timezone.utc))

        due: list[dict] = []
        for candidate, local_day, local_start_utc, local_end_utc in eligible:
            has_meal = (candidate.id, local_day) in meal_active
            has_water = (candidate.id, local_day) in water_active
            has_workout = any(
                local_start_utc <= ts < local_end_utc
                for ts in workouts_by_user.get(candidate.id, ())
            )
            if has_meal or has_water or has_workout:
                continue

            candidate.last_reminder_day = local_day
            due.append({
                "telegram_id": candidate.telegram_id,
                "first_name": candidate.first_name,
            })

        if due:
            db.commit()
        return {"due": due}

    return await run_in_threadpool(_collect_due)
