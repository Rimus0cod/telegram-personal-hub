import base64
import hashlib
import hmac
import logging
import re
import secrets
import time
from datetime import datetime, timedelta, timezone

import httpx
from fastapi import HTTPException
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.core import config
from app.models.models import MobileAuthChallenge, User, UserSession

logger = logging.getLogger(__name__)

CHALLENGE_TTL_SECONDS = 300
ACCESS_TOKEN_TTL_SECONDS = 1800
REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 3600
BOT_SIGNATURE_MAX_AGE_SECONDS = 60

_CODE_CHALLENGE_RE = re.compile(r"^[A-Za-z0-9\-_]{43,128}$")
_CODE_VERIFIER_RE = re.compile(r"^[A-Za-z0-9\-._~]{43,128}$")

_cached_bot_username: str | None = None


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _as_utc(dt: datetime) -> datetime:
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt


def hash_token(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def generate_secret_token() -> str:
    return secrets.token_urlsafe(32)


def verify_pkce_s256(code_verifier: str, code_challenge: str) -> bool:
    if not _CODE_VERIFIER_RE.match(code_verifier) or not _CODE_CHALLENGE_RE.match(code_challenge):
        return False
    digest = hashlib.sha256(code_verifier.encode("ascii")).digest()
    computed = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return hmac.compare_digest(computed, code_challenge)


def verify_bot_signature(
    timestamp_header: str | None,
    signature_header: str | None,
    raw_body: bytes,
    bot_token: str | None = None,
) -> None:
    token = bot_token if bot_token is not None else config.BOT_TOKEN
    if not token:
        raise HTTPException(503, "Telegram bot is not configured")
    if not timestamp_header or not signature_header:
        raise HTTPException(401, "Missing bot signature")
    try:
        ts = int(timestamp_header)
    except ValueError:
        raise HTTPException(401, "Invalid bot timestamp") from None
    if abs(int(time.time()) - ts) > BOT_SIGNATURE_MAX_AGE_SECONDS:
        raise HTTPException(401, "Expired bot signature")
    signed_payload = f"{ts}.".encode("utf-8") + raw_body
    expected = hmac.new(token.encode("utf-8"), signed_payload, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, signature_header.strip()):
        raise HTTPException(401, "Invalid bot signature")


def get_bot_username(bot_token: str | None = None) -> str:
    global _cached_bot_username
    if config.BOT_USERNAME:
        return config.BOT_USERNAME
    if _cached_bot_username:
        return _cached_bot_username
    token = bot_token if bot_token is not None else config.BOT_TOKEN
    if not token:
        raise HTTPException(503, "Telegram bot is not configured")
    try:
        resp = httpx.get(f"https://api.telegram.org/bot{token}/getMe", timeout=5.0)
        resp.raise_for_status()
        payload = resp.json()
        username = payload.get("result", {}).get("username")
        if isinstance(username, str) and username.strip():
            _cached_bot_username = username.strip().lstrip("@")
            return _cached_bot_username
    except Exception as error:
        logger.warning("Failed to resolve bot username (%s)", type(error).__name__)
    raise HTTPException(503, "Telegram bot username unavailable")


def create_challenge(
    db: Session,
    *,
    code_challenge: str,
    device_name: str,
    bot_username: str | None = None,
) -> dict:
    if not _CODE_CHALLENGE_RE.match(code_challenge):
        raise HTTPException(400, "Invalid PKCE code_challenge")
    resolved_username = bot_username or get_bot_username()
    challenge_id = secrets.token_urlsafe(24)
    raw_nonce = secrets.token_urlsafe(24)
    now = _utc_now()
    expires_at = now + timedelta(seconds=CHALLENGE_TTL_SECONDS)

    # Opportunistically remove expired challenges older than 24h.
    stale_cutoff = now - timedelta(hours=24)
    db.query(MobileAuthChallenge).filter(
        MobileAuthChallenge.expires_at < stale_cutoff
    ).delete(synchronize_session=False)

    row = MobileAuthChallenge(
        challenge_id=challenge_id,
        nonce_hash=hash_token(raw_nonce),
        code_challenge=code_challenge,
        device_name=(device_name or "Android").strip()[:120] or "Android",
        status="pending",
        created_at=now,
        expires_at=expires_at,
    )
    db.add(row)
    db.commit()
    return {
        "challenge_id": challenge_id,
        "bot_url": f"https://t.me/{resolved_username}?start=auth_{raw_nonce}",
        "expires_in": CHALLENGE_TTL_SECONDS,
    }


def approve_or_deny_challenge(
    db: Session,
    *,
    nonce: str,
    approved: bool,
    user: User | None,
) -> str:
    now = _utc_now()
    row = (
        db.query(MobileAuthChallenge)
        .filter(MobileAuthChallenge.nonce_hash == hash_token(nonce))
        .first()
    )
    if row is None:
        raise HTTPException(404, "Auth challenge not found")
    if _as_utc(row.expires_at) <= now:
        raise HTTPException(410, "Auth challenge expired")
    if row.status != "pending":
        raise HTTPException(409, "Auth challenge already resolved")

    if approved:
        if user is None:
            raise HTTPException(400, "Telegram user required")
        row.user_id = user.id
        row.status = "approved"
        row.approved_at = now
    else:
        row.status = "denied"
    db.commit()
    return row.status


def get_challenge_status(db: Session, challenge_id: str) -> str:
    row = (
        db.query(MobileAuthChallenge)
        .filter(MobileAuthChallenge.challenge_id == challenge_id)
        .first()
    )
    if row is None:
        raise HTTPException(404, "Auth challenge not found")
    if row.status in ("pending", "approved") and _as_utc(row.expires_at) <= _utc_now():
        return "expired"
    return row.status


def create_user_session(
    db: Session,
    *,
    user: User,
    device_name: str,
) -> tuple[str, str, int]:
    now = _utc_now()
    # Prune sessions that are long expired or long revoked; keep recent rows so
    # refresh token reuse detection continues to work.
    stale_cutoff = now - timedelta(days=7)
    db.query(UserSession).filter(
        UserSession.user_id == user.id,
        or_(
            UserSession.refresh_expires_at < stale_cutoff,
            UserSession.revoked_at < stale_cutoff,
        ),
    ).delete(synchronize_session=False)

    access_token = generate_secret_token()
    refresh_token = generate_secret_token()
    session = UserSession(
        user_id=user.id,
        device_name=(device_name or "Unknown").strip()[:120] or "Unknown",
        access_token_hash=hash_token(access_token),
        refresh_token_hash=hash_token(refresh_token),
        previous_refresh_token_hash=None,
        access_expires_at=now + timedelta(seconds=ACCESS_TOKEN_TTL_SECONDS),
        refresh_expires_at=now + timedelta(seconds=REFRESH_TOKEN_TTL_SECONDS),
        created_at=now,
        last_used_at=now,
    )
    db.add(session)
    db.commit()
    return access_token, refresh_token, ACCESS_TOKEN_TTL_SECONDS


def exchange_challenge(
    db: Session,
    *,
    challenge_id: str,
    code_verifier: str,
) -> tuple[User, str, str, int]:
    now = _utc_now()
    row = (
        db.query(MobileAuthChallenge)
        .filter(MobileAuthChallenge.challenge_id == challenge_id)
        .first()
    )
    if row is None:
        raise HTTPException(404, "Auth challenge not found")
    if _as_utc(row.expires_at) <= now:
        raise HTTPException(401, "Auth challenge expired")
    if row.status != "approved" or row.user_id is None:
        raise HTTPException(409, "Auth challenge is not approved")
    if not verify_pkce_s256(code_verifier, row.code_challenge):
        raise HTTPException(401, "Invalid PKCE code_verifier")

    # Atomically claim the challenge so concurrent exchanges cannot mint two sessions.
    updated = (
        db.query(MobileAuthChallenge)
        .filter(
            MobileAuthChallenge.id == row.id,
            MobileAuthChallenge.status == "approved",
        )
        .update({"status": "consumed", "consumed_at": now}, synchronize_session=False)
    )
    if updated != 1:
        db.rollback()
        raise HTTPException(409, "Auth challenge already consumed")

    user = db.query(User).filter(User.id == row.user_id).first()
    if user is None:
        db.rollback()
        raise HTTPException(404, "User not found")

    access_token, refresh_token, expires_in = create_user_session(
        db,
        user=user,
        device_name=row.device_name,
    )
    return user, access_token, refresh_token, expires_in


def refresh_session(db: Session, *, refresh_token: str) -> tuple[User, str, str, int]:
    now = _utc_now()
    token_hash = hash_token(refresh_token)

    reused = (
        db.query(UserSession)
        .filter(UserSession.previous_refresh_token_hash == token_hash)
        .with_for_update()
        .first()
    )
    if reused is not None:
        # Refresh token reuse detected: revoke the entire session immediately.
        reused.revoked_at = now
        db.commit()
        raise HTTPException(401, "Session revoked due to token reuse")

    session = (
        db.query(UserSession)
        .filter(UserSession.refresh_token_hash == token_hash)
        .with_for_update()
        .first()
    )
    if (
        session is None
        or session.revoked_at is not None
        or _as_utc(session.refresh_expires_at) <= now
    ):
        raise HTTPException(401, "Invalid or expired refresh token")

    user = db.query(User).filter(User.id == session.user_id).first()
    if user is None:
        raise HTTPException(401, "User not found")

    new_access = generate_secret_token()
    new_refresh = generate_secret_token()
    session.previous_refresh_token_hash = session.refresh_token_hash
    session.access_token_hash = hash_token(new_access)
    session.refresh_token_hash = hash_token(new_refresh)
    session.access_expires_at = now + timedelta(seconds=ACCESS_TOKEN_TTL_SECONDS)
    session.refresh_expires_at = now + timedelta(seconds=REFRESH_TOKEN_TTL_SECONDS)
    session.last_used_at = now
    db.commit()
    return user, new_access, new_refresh, ACCESS_TOKEN_TTL_SECONDS


def revoke_session_by_access_token(db: Session, *, access_token: str) -> None:
    session = (
        db.query(UserSession)
        .filter(
            UserSession.access_token_hash == hash_token(access_token),
            UserSession.revoked_at.is_(None),
        )
        .first()
    )
    if session is not None:
        session.revoked_at = _utc_now()
        db.commit()
