from datetime import date, datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies.auth import current_user
from app.models.models import (
    BodyWeight, User, WorkoutSession, WorkoutSessionExercise as Exercise,
    WorkoutSessionSet as Set,
)

router = APIRouter(prefix="/progress", tags=["progress"])


class Measurement(BaseModel):
    grams: int = Field(strict=True, ge=1000, le=1000000)


@router.get("/weight")
def measurements(db: Session = Depends(get_db), user: User = Depends(current_user)):
    rows = db.query(BodyWeight).filter_by(user_id=user.id).order_by(BodyWeight.day.desc()).limit(365)
    return [{"day": row.day, "grams": row.grams} for row in rows]


@router.put("/weight/{day}")
def measure(day: date, body: Measurement, db: Session = Depends(get_db), user: User = Depends(current_user)):
    # Accept the current day even in UTC+14.
    if not date(1900, 1, 1) <= day <= (datetime.now(timezone.utc) + timedelta(hours=14)).date():
        raise HTTPException(422, "Invalid measurement date")
    insert = pg_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
    stmt = insert(BodyWeight).values(user_id=user.id, day=day.isoformat(), grams=body.grams)
    db.execute(stmt.on_conflict_do_update(
        index_elements=["user_id", "day"], set_={"grams": body.grams},
    ))
    db.commit()
    return {"day": day, "grams": body.grams}


@router.get("/training")
def training(db: Session = Depends(get_db), user: User = Depends(current_user)):
    # Return timestamps so the client can group by local day, including DST changes.
    session = WorkoutSession
    completed = db.query(session).filter(session.user_id == user.id, session.status == "completed")
    recent = completed.filter(
        session.finished_at >= datetime.now(timezone.utc) - timedelta(days=30)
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
