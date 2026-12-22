"""What the frontend learns from the context, and the closed username sign-up."""

from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from english_for_developers.accounts.passwords import hash_password
from english_for_developers.storage.models import User
from tests.integration import email_auth as auth
from tests.integration import test_telegram_signin as telegram

EMAIL = "reader@example.test"
telegram_client = telegram.telegram_client
known_user_id = telegram.known_user_id
private_key = telegram.private_key
registration_client = telegram.registration_client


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


def test_a_telegram_sign_in_returns_the_email(
    telegram_client: TestClient,
    known_user_id: UUID,
    private_key: rsa.RSAPrivateKey,
    test_engine: Engine,
) -> None:
    with Session(test_engine) as db, db.begin():
        user = db.get(User, known_user_id)
        assert user is not None
        user.email, user.email_verified_at = EMAIL, datetime.now(UTC)
    headers = telegram.registration.flow._mutation_headers(telegram_client)
    nonce = telegram._issue_nonce(telegram_client, headers)
    response = telegram_client.post(
        telegram.SIGNIN_PATH,
        headers=headers,
        json={"id_token": telegram._sign_token(private_key, nonce)},
    )
    assert response.json()["email"] == EMAIL
