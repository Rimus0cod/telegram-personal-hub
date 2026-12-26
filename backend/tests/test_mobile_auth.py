import base64
import hashlib
import hmac
import json
import secrets
import time
from urllib.parse import parse_qsl, urlparse

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect
from sqlalchemy.orm import sessionmaker

from app.core import config as app_config
from app.database import get_db
from app.main import app as fastapi_app
from app.models.models import User


@pytest.fixture()
def auth_client(sqlite_engine):
    Session = sessionmaker(bind=sqlite_engine, autoflush=False, expire_on_commit=False)
    db = Session()
    fastapi_app.dependency_overrides[get_db] = lambda: db
    client = TestClient(fastapi_app)
    try:
        yield client, db
    finally:
        fastapi_app.dependency_overrides.clear()
        db.close()


def _pkce_pair():
    verifier = secrets.token_urlsafe(48)
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return verifier, challenge


def _sign_bot_payload(payload: dict, bot_token: str) -> tuple[bytes, dict[str, str]]:
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    ts = str(int(time.time()))
    sig = hmac.new(bot_token.encode("utf-8"), f"{ts}.".encode("utf-8") + raw, hashlib.sha256).hexdigest()
    return raw, {
        "Content-Type": "application/json",
        "X-Bot-Timestamp": ts,
        "X-Bot-Signature": sig,
    }


def _complete_mobile_login(client, monkeypatch, tg_user: dict, bot_token: str = "test-bot-token"):
    monkeypatch.setattr(app_config, "BOT_TOKEN", bot_token)
    monkeypatch.setattr(app_config, "BOT_USERNAME", "PersonalHubTestBot")
    verifier, challenge = _pkce_pair()

    start_res = client.post(
        "/api/v1/auth/mobile/start",
        json={
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "device_name": "SM-S931B",
        },
    )
    assert start_res.status_code == 200, start_res.text
    start_data = start_res.json()
    challenge_id = start_data["challenge_id"]
    parsed_url = urlparse(start_data["bot_url"])
    start_param = dict(parse_qsl(parsed_url.query))["start"]
    assert start_param.startswith("auth_")
    nonce = start_param[5:]

    raw_body, headers = _sign_bot_payload(
        {"nonce": nonce, "approved": True, "telegram_user": tg_user},
        bot_token,
    )
    approve_res = client.post("/api/v1/auth/mobile/approve", content=raw_body, headers=headers)
    assert approve_res.status_code == 200, approve_res.text
    assert approve_res.json()["status"] == "approved"

    status_res = client.get(f"/api/v1/auth/mobile/status/{challenge_id}")
    assert status_res.status_code == 200
    assert status_res.json()["status"] == "approved"

    exchange_res = client.post(
        "/api/v1/auth/mobile/exchange",
        json={"challenge_id": challenge_id, "code_verifier": verifier},
    )
    assert exchange_res.status_code == 200, exchange_res.text
    return exchange_res.json(), verifier


def test_mobile_auth_links_existing_user_and_isolates_accounts(auth_client, monkeypatch):
    client, db = auth_client
    existing = User(telegram_id=987654321, username="alex", first_name="Alex", last_name="K")
    db.add(existing)
    db.commit()
    db.refresh(existing)
    existing_id = existing.id

    tokens_a, _ = _complete_mobile_login(
        client,
        monkeypatch,
        {"id": 987654321, "username": "alex", "first_name": "Alex", "last_name": "K"},
    )
    assert tokens_a["user"]["id"] == existing_id
    assert db.query(User).filter(User.telegram_id == 987654321).count() == 1

    # Access protected endpoints with Bearer token.
    me_res = client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {tokens_a['access_token']}"},
    )
    assert me_res.status_code == 200
    assert me_res.json()["id"] == existing_id

    note_res = client.post(
        "/api/v1/notes",
        json={"title": "User A private note", "content": "secret"},
        headers={"Authorization": f"Bearer {tokens_a['access_token']}"},
    )
    assert note_res.status_code == 201

    # Second distinct Telegram user gets isolated account and cannot see User A's note.
    tokens_b, _ = _complete_mobile_login(
        client,
        monkeypatch,
        {"id": 111222333, "username": "bob", "first_name": "Bob"},
    )
    assert tokens_b["user"]["id"] != existing_id

    notes_b = client.get(
        "/api/v1/notes",
        headers={"Authorization": f"Bearer {tokens_b['access_token']}"},
    )
    assert notes_b.status_code == 200
    assert notes_b.json() == []


def test_mobile_auth_rejects_bad_pkce_and_bad_bot_signature(auth_client, monkeypatch):
    client, _ = auth_client
    monkeypatch.setattr(app_config, "BOT_TOKEN", "test-bot-token")
    monkeypatch.setattr(app_config, "BOT_USERNAME", "PersonalHubTestBot")
    verifier, challenge = _pkce_pair()

    start_res = client.post(
        "/api/v1/auth/mobile/start",
        json={"code_challenge": challenge, "code_challenge_method": "S256"},
    )
    assert start_res.status_code == 200
    challenge_id = start_res.json()["challenge_id"]
    nonce = dict(parse_qsl(urlparse(start_res.json()["bot_url"]).query))["start"][5:]

    # Bad bot signature must be rejected.
    bad_approve = client.post(
        "/api/v1/auth/mobile/approve",
        json={"nonce": nonce, "approved": True, "telegram_user": {"id": 555, "first_name": "X"}},
        headers={"X-Bot-Timestamp": str(int(time.time())), "X-Bot-Signature": "deadbeef"},
    )
    assert bad_approve.status_code == 401

    # Valid bot approval.
    raw_body, headers = _sign_bot_payload(
        {"nonce": nonce, "approved": True, "telegram_user": {"id": 555, "first_name": "X"}},
        "test-bot-token",
    )
    assert client.post("/api/v1/auth/mobile/approve", content=raw_body, headers=headers).status_code == 200

    # Wrong PKCE verifier must fail.
    wrong_verifier, _ = _pkce_pair()
    bad_exchange = client.post(
        "/api/v1/auth/mobile/exchange",
        json={"challenge_id": challenge_id, "code_verifier": wrong_verifier},
    )
    assert bad_exchange.status_code == 401

    # Correct verifier succeeds once, second exchange fails.
    ok_exchange = client.post(
        "/api/v1/auth/mobile/exchange",
        json={"challenge_id": challenge_id, "code_verifier": verifier},
    )
    assert ok_exchange.status_code == 200
    replay_exchange = client.post(
        "/api/v1/auth/mobile/exchange",
        json={"challenge_id": challenge_id, "code_verifier": verifier},
    )
    assert replay_exchange.status_code == 409


def test_mobile_auth_refresh_rotation_reuse_detection_and_logout(auth_client, monkeypatch):
    client, _ = auth_client
    tokens, _ = _complete_mobile_login(
        client,
        monkeypatch,
        {"id": 444555666, "first_name": "Rotator"},
    )

    refresh_res = client.post(
        "/api/v1/auth/mobile/refresh",
        json={"refresh_token": tokens["refresh_token"]},
    )
    assert refresh_res.status_code == 200
    rotated = refresh_res.json()
    assert rotated["access_token"] != tokens["access_token"]
    assert rotated["refresh_token"] != tokens["refresh_token"]

    # Reusing the old refresh token revokes the session.
    reuse_res = client.post(
        "/api/v1/auth/mobile/refresh",
        json={"refresh_token": tokens["refresh_token"]},
    )
    assert reuse_res.status_code == 401

    # Even the rotated access token is now revoked.
    me_after_reuse = client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {rotated['access_token']}"},
    )
    assert me_after_reuse.status_code == 401

    # Fresh login + explicit logout revokes access token.
    tokens2, _ = _complete_mobile_login(
        client,
        monkeypatch,
        {"id": 444555666, "first_name": "Rotator"},
    )
    logout_res = client.post(
        "/api/v1/auth/mobile/logout",
        headers={"Authorization": f"Bearer {tokens2['access_token']}"},
    )
    assert logout_res.status_code == 204
    me_after_logout = client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {tokens2['access_token']}"},
    )
    assert me_after_logout.status_code == 401


def test_alembic_0019_migration_creates_mobile_auth_tables(tmp_path):
    import os
    import subprocess
    import sys

    db_file = tmp_path / "mig_0019.db"
    db_url = f"sqlite:///{db_file}"
    env = {**os.environ, "DATABASE_URL": db_url}
    subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", "head"],
        check=True,
        env=env,
    )

    engine = create_engine(db_url)
    inspector = inspect(engine)
    assert inspector.has_table("mobile_auth_challenges")
    assert inspector.has_table("user_sessions")


def test_private_android_release(auth_client, monkeypatch, tmp_path):
    from app.api import android_updates

    client, _ = auth_client
    monkeypatch.setattr(android_updates, "RELEASES", tmp_path)
    apk = b"test apk bytes"
    digest = hashlib.sha256(apk).hexdigest()
    manifest = {"code": 7, "version": "1.3.1", "sha256": digest, "size": len(apk)}
    latest = "/api/v1/android/latest"
    url = "/api/v1/android/apk/" + digest
    assert client.get(latest).status_code == client.get(url).status_code == 401
    tokens, _ = _complete_mobile_login(client, monkeypatch, {"id": 392, "first_name": "Test"})
    headers = {"Authorization": f"Bearer {tokens['access_token']}"}
    assert client.get(latest, headers=headers).status_code == 503
    target = tmp_path / "latest.json"
    target.write_text(json.dumps(manifest))
    assert client.get(latest, headers=headers).status_code == 503
    (tmp_path / f"{digest}.apk").write_bytes(apk)
    assert client.get(latest, headers=headers).json() == manifest
    response = client.get(url, headers=headers)
    assert response.content == apk
    assert response.headers["cache-control"] == "private, no-store"
    assert client.get(url + "x", headers=headers).status_code == 404
    target.write_text(json.dumps(dict(manifest, sha256="../file")))
    assert client.get(latest, headers=headers).status_code == 503
    assert client.post("/api/v1/auth/mobile/logout", headers=headers).status_code == 204
    assert client.get(url, headers=headers).status_code == 401


def _signed_tma_init_data(bot_token: str, user_payload: dict, auth_date: int | None = None) -> str:
    from urllib.parse import urlencode

    fields = {
        "auth_date": str(auth_date if auth_date is not None else int(time.time())),
        "user": json.dumps(user_payload, separators=(",", ":")),
    }
    data = "\n".join(f"{k}={v}" for k, v in sorted(fields.items()))
    secret = hmac.new(b"WebAppData", bot_token.encode("utf-8"), hashlib.sha256).digest()
    fields["hash"] = hmac.new(secret, data.encode("utf-8"), hashlib.sha256).hexdigest()
    return urlencode(fields)


def test_tma_session_exchange_refresh_and_isolation(auth_client, monkeypatch):
    from app.services import telegram_auth

    client, _ = auth_client
    bot_token = "test-tma-token"
    monkeypatch.setattr(app_config, "BOT_TOKEN", bot_token)
    monkeypatch.setattr(telegram_auth, "BOT_TOKEN", bot_token)

    init_a = _signed_tma_init_data(bot_token, {"id": 5001, "first_name": "Alice", "username": "alice"})
    init_b = _signed_tma_init_data(bot_token, {"id": 5002, "first_name": "Bob", "username": "bob"})

    res_a = client.post("/api/v1/auth/tma/session", headers={"Authorization": f"tma {init_a}"})
    assert res_a.status_code == 200, res_a.text
    data_a = res_a.json()
    assert data_a["access_token"]
    assert data_a["refresh_token"]
    assert data_a["expires_in"] > 0
    assert data_a["user"]["telegram_id"] == 5001

    headers_a = {"Authorization": f"Bearer {data_a['access_token']}"}
    me_a = client.get("/api/v1/auth/me", headers=headers_a)
    assert me_a.status_code == 200
    assert me_a.json()["telegram_id"] == 5001

    note_res = client.post("/api/v1/notes", json={"title": "Alice secret", "content": "private"}, headers=headers_a)
    assert note_res.status_code == 201
    note_id = note_res.json()["id"]

    # Refresh rotates the TMA session just like mobile sessions.
    refresh_res = client.post(
        "/api/v1/auth/mobile/refresh",
        json={"refresh_token": data_a["refresh_token"]},
    )
    assert refresh_res.status_code == 200, refresh_res.text
    rotated = refresh_res.json()
    assert rotated["access_token"] != data_a["access_token"]
    assert rotated["refresh_token"] != data_a["refresh_token"]
    assert client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {rotated['access_token']}"},
    ).status_code == 200

    # User B gets an isolated session and cannot read Alice's notes.
    res_b = client.post("/api/v1/auth/tma/session", headers={"Authorization": f"tma {init_b}"})
    assert res_b.status_code == 200, res_b.text
    headers_b = {"Authorization": f"Bearer {res_b.json()['access_token']}"}
    notes_b = client.get("/api/v1/notes", headers=headers_b)
    assert notes_b.status_code == 200
    assert all(item["id"] != note_id for item in notes_b.json())
    assert client.get(f"/api/v1/notes/{note_id}", headers=headers_b).status_code == 404


def test_tma_session_rejects_missing_bearer_invalid_and_expired(auth_client, monkeypatch):
    from app.services import telegram_auth

    client, _ = auth_client
    bot_token = "test-tma-token"
    monkeypatch.setattr(app_config, "BOT_TOKEN", bot_token)
    monkeypatch.setattr(telegram_auth, "BOT_TOKEN", bot_token)

    assert client.post("/api/v1/auth/tma/session").status_code == 401

    valid_init = _signed_tma_init_data(bot_token, {"id": 5003, "first_name": "Carol"})
    valid_res = client.post("/api/v1/auth/tma/session", headers={"Authorization": f"tma {valid_init}"})
    assert valid_res.status_code == 200
    bearer_token = valid_res.json()["access_token"]

    # Bearer token must never mint a fresh session.
    assert client.post(
        "/api/v1/auth/tma/session",
        headers={"Authorization": f"Bearer {bearer_token}"},
    ).status_code == 401

    # Invalid signature rejected.
    assert client.post(
        "/api/v1/auth/tma/session",
        headers={"Authorization": f"tma {valid_init}tampered"},
    ).status_code == 401

    # Expired initData rejected.
    expired_init = _signed_tma_init_data(
        bot_token,
        {"id": 5003, "first_name": "Carol"},
        auth_date=int(time.time()) - 90_000,
    )
    assert client.post(
        "/api/v1/auth/tma/session",
        headers={"Authorization": f"tma {expired_init}"},
    ).status_code == 401


def test_tma_session_validates_init_data_once(auth_client, monkeypatch):
    from app.services import telegram_auth

    client, _ = auth_client
    bot_token = "test-tma-token"
    monkeypatch.setattr(app_config, "BOT_TOKEN", bot_token)
    monkeypatch.setattr(telegram_auth, "BOT_TOKEN", bot_token)

    calls = {"n": 0}
    orig_validate = telegram_auth.validate_init_data

    def counting_validate(init_data: str, bot_token_arg=None):
        calls["n"] += 1
        return orig_validate(init_data, bot_token_arg)

    monkeypatch.setattr("app.dependencies.auth.validate_init_data", counting_validate)
    init_data = _signed_tma_init_data(bot_token, {"id": 5009, "first_name": "Once"})
    res = client.post("/api/v1/auth/tma/session", headers={"Authorization": f"tma {init_data}"})
    assert res.status_code == 200
    assert calls["n"] == 1
