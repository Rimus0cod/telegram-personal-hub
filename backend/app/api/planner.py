from datetime import date, datetime, timezone

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies.auth import current_user
from app.models.models import DailyJournal, User


router = APIRouter(prefix="/planner", tags=["planner"])


class DailyJournalInput(BaseModel):
    content: str = Field(max_length=20000)


def output(entry: DailyJournal | None, day: date):
    return {
        "day": day.isoformat(),
        "content": entry.content if entry else "",
        "updated_at": entry.updated_at if entry else None,
    }


@router.get("/days")
def list_days(q: str = Query("", max_length=100), db: Session = Depends(get_db), user: User = Depends(current_user)):
    rows = db.query(DailyJournal).filter(DailyJournal.user_id == user.id, DailyJournal.content != "")
    if q:
        rows = rows.filter(DailyJournal.content.ilike(f"%{q}%") | DailyJournal.day.contains(q))
    return [output(row, date.fromisoformat(row.day)) for row in rows.order_by(DailyJournal.updated_at.desc())]


@router.get("/days/{day}")
def get_day(day: date, db: Session = Depends(get_db), user: User = Depends(current_user)):
    entry = db.query(DailyJournal).filter_by(user_id=user.id, day=day.isoformat()).first()
    return output(entry, day)


@router.put("/days/{day}")
def save_day(day: date, body: DailyJournalInput, db: Session = Depends(get_db), user: User = Depends(current_user)):
    key = day.isoformat()
    entry = db.query(DailyJournal).filter_by(user_id=user.id, day=key).first()
    if entry is None:
        entry = DailyJournal(user_id=user.id, day=key, content=body.content)
        db.add(entry)
    else:
        entry.content = body.content
        entry.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(entry)
    return output(entry, day)
