from datetime import date, datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies.auth import current_user
from app.models.models import (
    BodyWeight, MealEntry, User, WaterLog, WorkoutSession,
    WorkoutSessionExercise as Exercise, WorkoutSessionSet as Set,
)

router = APIRouter(prefix="/progress", tags=["progress"])


class Measurement(BaseModel):
    grams: int = Field(strict=True, ge=1000, le=1000000)


class WaterMeasurement(BaseModel):
    ml: int = Field(strict=True, ge=0, le=20000)


class WaterDelta(BaseModel):
    delta_ml: int = Field(strict=True, ge=-5000, le=5000)


def _validate_measurement_day(day: date) -> None:
    # Accept the current day even in UTC+14.
    if not date(1900, 1, 1) <= day <= (datetime.now(timezone.utc) + timedelta(hours=14)).date():
        raise HTTPException(422, "Invalid measurement date")


@router.get("/weight")
def measurements(db: Session = Depends(get_db), user: User = Depends(current_user)):
    rows = db.query(BodyWeight).filter_by(user_id=user.id).order_by(BodyWeight.day.desc()).limit(365)
    return [{"day": row.day, "grams": row.grams} for row in rows]


@router.put("/weight/{day}")
def measure(day: date, body: Measurement, db: Session = Depends(get_db), user: User = Depends(current_user)):
    _validate_measurement_day(day)
    insert = pg_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
    stmt = insert(BodyWeight).values(user_id=user.id, day=day.isoformat(), grams=body.grams)
    db.execute(stmt.on_conflict_do_update(
        index_elements=["user_id", "day"], set_={"grams": body.grams},
    ))
    db.commit()
    return {"day": day, "grams": body.grams}


@router.get("/water")
def water_logs(db: Session = Depends(get_db), user: User = Depends(current_user)):
    rows = db.query(WaterLog).filter_by(user_id=user.id).order_by(WaterLog.day.desc()).limit(365)
    return [{"day": row.day, "ml": row.ml} for row in rows]


@router.put("/water/{day}")
def set_water(day: date, body: WaterMeasurement, db: Session = Depends(get_db), user: User = Depends(current_user)):
    _validate_measurement_day(day)
    insert = pg_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
    stmt = insert(WaterLog).values(user_id=user.id, day=day.isoformat(), ml=body.ml)
    db.execute(stmt.on_conflict_do_update(
        index_elements=["user_id", "day"], set_={"ml": body.ml},
    ))
    db.commit()
    return {"day": day, "ml": body.ml}


@router.post("/water/{day}/add")
def add_water(day: date, body: WaterDelta, db: Session = Depends(get_db), user: User = Depends(current_user)):
    _validate_measurement_day(day)
    day_str = day.isoformat()
    insert = pg_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
    row = db.query(WaterLog).filter_by(user_id=user.id, day=day_str).first()
    next_ml = max(0, min(20000, (row.ml if row else 0) + body.delta_ml))
    stmt = insert(WaterLog).values(user_id=user.id, day=day_str, ml=next_ml)
    db.execute(stmt.on_conflict_do_update(
        index_elements=["user_id", "day"], set_={"ml": next_ml},
    ))
    db.commit()
    return {"day": day, "ml": next_ml}


@router.get("/training")
def training(db: Session = Depends(get_db), user: User = Depends(current_user)):
    # Return timestamps so the client can group by local day, including DST changes.
    session = WorkoutSession
    completed = db.query(session).filter(session.user_id == user.id, session.status == "completed")
    recent = completed.filter(
        session.finished_at >= datetime.now(timezone.utc) - timedelta(days=32)
    ).with_entities(session.finished_at, session.duration_seconds).all()
    records = (
        completed.join(Exercise, Exercise.session_id == session.id)
        .join(Set, Set.session_exercise_id == Exercise.id)
        .filter(Set.completed.is_(True), Set.set_type != "warmup", Set.actual_weight > 0, Set.actual_reps > 0)
        .with_entities(Exercise.exercise_name_snapshot, func.max(Set.actual_weight).label("kg"))
        .group_by(Exercise.exercise_name_snapshot)
        .order_by(func.max(Set.actual_weight).desc(), Exercise.exercise_name_snapshot)
    )
    return {
        "sessions": [
            {"finished": end if end.tzinfo else end.replace(tzinfo=timezone.utc), "seconds": seconds}
            for end, seconds in recent
        ],
        "records": [{"name": name, "kg": kg} for name, kg in records],
    }


@router.get("/nutrition")
def nutrition_history(db: Session = Depends(get_db), user: User = Depends(current_user)):
    cutoff = (datetime.now(timezone.utc).date() - timedelta(days=35)).isoformat()
    rows = (
        db.query(
            MealEntry.day,
            MealEntry.calories,
            MealEntry.protein,
            MealEntry.carbs,
            MealEntry.fat,
        )
        .filter(MealEntry.user_id == user.id, MealEntry.day >= cutoff)
        .all()
    )
    by_day: dict[str, dict] = {}
    for day_str, calories, protein, carbs, fat in rows:
        bucket = by_day.setdefault(
            day_str,
            {
                "day": day_str,
                "calories": 0,
                "protein": 0.0,
                "carbs": 0.0,
                "fat": 0.0,
                "has_p": False,
                "has_c": False,
                "has_f": False,
                "partial_macros": False,
            },
        )
        bucket["calories"] += int(calories or 0)
        if protein is None:
            bucket["partial_macros"] = True
        else:
            bucket["protein"] += float(protein)
            bucket["has_p"] = True
        if carbs is None:
            bucket["partial_macros"] = True
        else:
            bucket["carbs"] += float(carbs)
            bucket["has_c"] = True
        if fat is None:
            bucket["partial_macros"] = True
        else:
            bucket["fat"] += float(fat)
            bucket["has_f"] = True

    return [
        {
            "day": b["day"],
            "calories": b["calories"],
            "protein": round(b["protein"], 1) if b["has_p"] else None,
            "carbs": round(b["carbs"], 1) if b["has_c"] else None,
            "fat": round(b["fat"], 1) if b["has_f"] else None,
            "partial_macros": b["partial_macros"],
        }
        for b in sorted(by_day.values(), key=lambda item: item["day"], reverse=True)
    ]


@router.get("/streak")
def streak(
    day: date | None = Query(default=None),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    target_day = day if day is not None else datetime.now(timezone.utc).date()
    _validate_measurement_day(target_day)
    start_day = target_day - timedelta(days=365)
    start_str = start_day.isoformat()
    end_str = target_day.isoformat()

    active_days: set[str] = set()
    for (d,) in (
        db.query(MealEntry.day)
        .filter(MealEntry.user_id == user.id, MealEntry.day >= start_str, MealEntry.day <= end_str)
        .distinct()
        .all()
    ):
        active_days.add(d)
    for (d,) in (
        db.query(WaterLog.day)
        .filter(
            WaterLog.user_id == user.id,
            WaterLog.ml > 0,
            WaterLog.day >= start_str,
            WaterLog.day <= end_str,
        )
        .distinct()
        .all()
    ):
        active_days.add(d)
    for (d,) in (
        db.query(BodyWeight.day)
        .filter(BodyWeight.user_id == user.id, BodyWeight.day >= start_str, BodyWeight.day <= end_str)
        .distinct()
        .all()
    ):
        active_days.add(d)
    for (finished_at,) in (
        db.query(WorkoutSession.finished_at)
        .filter(
            WorkoutSession.user_id == user.id,
            WorkoutSession.status == "completed",
            WorkoutSession.finished_at.is_not(None),
            WorkoutSession.finished_at >= datetime.combine(start_day, datetime.min.time(), tzinfo=timezone.utc),
        )
        .all()
    ):
        dt = finished_at if finished_at.tzinfo else finished_at.replace(tzinfo=timezone.utc)
        d = dt.astimezone(timezone.utc).date().isoformat()
        if start_str <= d <= end_str:
            active_days.add(d)

    active_today = end_str in active_days
    current_streak = 0
    cursor = target_day if active_today else target_day - timedelta(days=1)
    while cursor.isoformat() in active_days:
        current_streak += 1
        cursor -= timedelta(days=1)

    best_streak = 0
    run = 0
    prev_date: date | None = None
    for d_str in sorted(active_days):
        cur_date = date.fromisoformat(d_str)
        if prev_date is not None and (cur_date - prev_date).days == 1:
            run += 1
        else:
            run = 1
        if run > best_streak:
            best_streak = run
        prev_date = cur_date

    return {
        "current_streak": current_streak,
        "best_streak": best_streak,
        "active_today": active_today,
    }
