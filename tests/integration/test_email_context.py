"""What the frontend learns from the context, and the closed username sign-up."""

from datetime import UTC, datetime
from uuid import uuid4

import pytest
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from english_for_developers.accounts.passwords import hash_password
from english_for_developers.storage.models import User
from tests.integration import email_auth as auth

EMAIL = "reader@example.test"


@pytest.fixture(autouse=True)
def email_auth(monkeypatch: pytest.MonkeyPatch) -> None:
    auth.enable(monkeypatch)


@pytest.mark.parametrize("flag", ["true", "false"])
def test_the_context_says_whether_email_auth_is_on(
    monkeypatch: pytest.MonkeyPatch, flag: str
) -> None:
    monkeypatch.setenv("EMAIL_AUTH_ENABLED", flag)
    client, _ = auth.browser()
    assert client.get("/api/v1/context").json()["email_auth_enabled"] is (flag == "true")


def test_sign_in_and_context_carry_the_email(test_engine: Engine) -> None:
    now = datetime.now(UTC)
    with Session(test_engine) as db, db.begin():
        db.add(
            User(
                id=uuid4(),
                email=EMAIL,
                email_verified_at=now,
                password_hash=hash_password(auth.PASSWORD),
                created_at=now,
            )
        )
    client, headers = auth.browser()
    body = {"identifier": EMAIL, "password": auth.PASSWORD}
    signed_in = client.post("/api/v1/auth/login", headers=headers, json=body)
    assert (signed_in.json()["email"], signed_in.json()["username"]) == (EMAIL, None)
    assert client.get("/api/v1/context").json()["account"]["email"] == EMAIL


def test_a_confirmed_registration_returns_the_email(test_engine: Engine) -> None:
    client, headers = auth.browser()
    auth.start(client, headers, EMAIL)
    created = auth.confirm(client, headers, auth.code_for(test_engine, EMAIL))
    assert created.json()["email"] == EMAIL


def test_username_sign_up_is_closed_while_email_sign_up_is_on() -> None:
    client, headers = auth.browser()
    body = {"username": "newcomer", "password": auth.PASSWORD, "run_id": str(uuid4())}
    response = client.post("/api/v1/auth/register", headers=headers, json=body)
    assert (response.status_code, response.json()["code"]) == (404, "registration_closed")
