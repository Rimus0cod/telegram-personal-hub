"""Subscription plan status, AI quota checks, and usage recording."""

from datetime import datetime, timedelta, timezone
import logging
from typing import Literal

from sqlalchemy.orm import Session

from app.core import config
from app.models.models import AiUsageEvent, User

logger = logging.getLogger(__name__)

AiFeature = Literal["voice", "photo", "bot_voice", "bot_photo"]


def _as_utc(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def is_pro(user: User, now_utc: datetime | None = None) -> bool:
    if user.pro_until is None:
        return False
    ref = now_utc or datetime.now(timezone.utc)
    return _as_utc(user.pro_until) > _as_utc(ref)


def _local_day_start_utc(user: User, now_utc: datetime | None = None) -> datetime:
    ref = _as_utc(now_utc or datetime.now(timezone.utc))
    offset = timedelta(minutes=user.reminder_tz_offset_min or 0)
    local_now = ref + offset
    local_midnight = datetime.combine(local_now.date(), datetime.min.time(), tzinfo=timezone.utc)
    return local_midnight - offset


def count_user_ai_usage_today(
    db: Session,
    user: User,
    now_utc: datetime | None = None,
) -> int:
    start_utc = _local_day_start_utc(user, now_utc)
    return (
        db.query(AiUsageEvent.id)
        .filter(AiUsageEvent.user_id == user.id, AiUsageEvent.created_at >= start_utc)
        .count()
    )


def record_ai_usage(db: Session, user_id: int, kind: str) -> None:
    try:
        db.add(AiUsageEvent(user_id=user_id, kind=kind[:24]))
        db.commit()
    except Exception as exc:
        db.rollback()
        logger.warning("Failed to record AI usage (%s)", type(exc).__name__)


def check_ai_access(
    db: Session,
    user: User,
    feature: AiFeature,
) -> tuple[bool, str | None]:
    if not config.PRO_ENFORCEMENT_ENABLED or is_pro(user):
        return True, None
    if feature in ("photo", "bot_voice", "bot_photo"):
        return False, "pro_required"
    if count_user_ai_usage_today(db, user) >= config.FREE_AI_DAILY_LIMIT:
        return False, "free_limit_reached"
    return True, None


def extend_pro(user: User, days: int, now_utc: datetime | None = None) -> datetime | None:
    if days <= 0:
        user.pro_until = None
        return None
    ref = _as_utc(now_utc or datetime.now(timezone.utc))
    base = ref
    if user.pro_until is not None:
        current_end = _as_utc(user.pro_until)
        if current_end > base:
            base = current_end
    user.pro_until = base + timedelta(days=days)
    return user.pro_until
