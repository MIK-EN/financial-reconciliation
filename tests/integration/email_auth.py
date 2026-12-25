"""Helpers for the email sign-up tests."""

import os
from datetime import timedelta

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session

from english_for_developers.app import create_app
from english_for_developers.email_settings import EmailSettings
from english_for_developers.mail.outbox import decrypt_secret
from english_for_developers.storage.email_models import EmailOutbox

PASSWORD = "synthetic password for tests"
BASE = "/api/v1/auth/register"
ENV = {
    "EMAIL_AUTH_ENABLED": "true",
    "SMTP_HOST": "127.0.0.1",
    "SMTP_PORT": "1025",
    "SMTP_TLS": "none",
    "MAIL_FROM": "no-reply@localhost.test",
    "MAIL_DAILY_CAP": "200",
    "PUBLIC_BASE_URL": "http://127.0.0.1:5173",
    "AUTH_PEPPER": "p" * 32,
    "OUTBOX_KEY": Fernet.generate_key().decode(),
}


def enable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DATABASE_URL", os.environ["TEST_DATABASE_URL"])
    monkeypatch.setenv("REDIS_URL", os.environ["TEST_REDIS_URL"])
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)


def browser() -> tuple[TestClient, dict[str, str]]:
    """A separate browser with its own guest session and CSRF token."""
    client = TestClient(create_app(), base_url="http://testserver")
    headers = {"Origin": "http://testserver"}
    session = client.post("/api/v1/browser-session", headers=headers, json={})
    assert session.status_code == 201
    return client, {**headers, "X-CSRF-Token": session.json()["csrf_token"]}


def start(client: TestClient, headers: dict[str, str], email: str, **extra: object):
    body = {"email": email, "password": PASSWORD, **extra}
    return client.post(f"{BASE}/start", headers=headers, json=body)


def resend(client: TestClient, headers: dict[str, str]):
    return client.post(f"{BASE}/resend", headers=headers, json={})


def confirm(client: TestClient, headers: dict[str, str], code: str):
    return client.post(f"{BASE}/confirm", headers=headers, json={"code": code})


def letters(engine: Engine, email: str) -> list[EmailOutbox]:
    with Session(engine) as db:
        return list(
            db.scalars(
                select(EmailOutbox)
                .where(EmailOutbox.to_email == email)
                .order_by(EmailOutbox.created_at)
            )
        )


def code_for(engine: Engine, email: str) -> str:
    payload = letters(engine, email)[-1].payload
    assert payload is not None
    return decrypt_secret(EmailSettings.from_env(), payload)


def wrong(code: str) -> str:
    return f"{(int(code) + 1) % 1_000_000:06d}"


def pass_time(engine: Engine, amount: timedelta) -> None:
    """Age the pending registrations instead of faking the clock."""
    with engine.begin() as connection:
        connection.execute(
            text(
                "UPDATE pending_registrations SET created_at = created_at - :amount, "
                "expires_at = expires_at - :amount, last_sent_at = last_sent_at - :amount"
            ),
            {"amount": amount},
        )


def count(engine: Engine, table: str) -> int:
    with engine.connect() as connection:
        return int(connection.execute(text(f"SELECT count(*) FROM {table}")).scalar_one())
