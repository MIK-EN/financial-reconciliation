"""Forgot and reset: one-time links, limits and what the answers reveal."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session

from english_for_developers.accounts import password_reset
from english_for_developers.accounts.passwords import hash_password
from english_for_developers.storage.email_models import PasswordReset
from english_for_developers.storage.models import User
from tests.integration import email_auth as auth

EMAIL, UNKNOWN = "reader@example.test", "nobody@example.test"
NEW = "a brand new synthetic password"
FORGOT, RESET = "/api/v1/auth/password/forgot", "/api/v1/auth/password/reset"
ORIGIN = {"Origin": "http://testserver"}


@pytest.fixture(autouse=True)
def account(monkeypatch: pytest.MonkeyPatch, test_engine: Engine) -> None:
    auth.enable(monkeypatch)
    add_user(test_engine, EMAIL, hash_password(auth.PASSWORD))


def add_user(engine: Engine, email: str, password_hash: str | None) -> None:
    now = datetime.now(UTC)
    with Session(engine) as db, db.begin():
        db.add(
            User(
                id=uuid4(),
                email=email,
                email_verified_at=now,
                password_hash=password_hash,
                created_at=now,
            )
        )


def clean_browser() -> TestClient:
    client, _ = auth.browser()
    client.cookies.clear()
    return client


def forgot(client: TestClient, email: str = EMAIL):
    return client.post(FORGOT, headers=ORIGIN, json={"email": email})


def reset(client: TestClient, token: str, password: str = NEW):
    return client.post(RESET, headers=ORIGIN, json={"token": token, "password": password})


def token_for(engine: Engine, email: str = EMAIL) -> str:
    return auth.code_for(engine, email)


def age(engine: Engine, amount: timedelta) -> None:
    with engine.begin() as connection:
        connection.execute(
            text(
                "UPDATE password_resets SET created_at = created_at - :a, "
                "expires_at = expires_at - :a"
            ),
            {"a": amount},
        )


def login(password: str, identifier: str = EMAIL) -> int:
    client, headers = auth.browser()
    body = {"identifier": identifier, "password": password}
    return client.post("/api/v1/auth/login", headers=headers, json=body).status_code


def test_the_link_sets_a_new_password_once_and_ends_every_session(test_engine: Engine) -> None:
    signed_in, headers = auth.browser()
    body = {"identifier": EMAIL, "password": auth.PASSWORD}
    assert signed_in.post("/api/v1/auth/login", headers=headers, json=body).status_code == 200
    client = clean_browser()
    response = forgot(client)
    assert (response.status_code, response.content) == (202, b"")
    token = token_for(test_engine)
    with Session(test_engine) as db:
        stored = db.scalars(select(PasswordReset.token_hash)).one()
        assert token not in stored and len(token) >= 43

    done = reset(client, token)

    assert done.status_code == 204 and "set-cookie" not in done.headers
    assert done.headers["cache-control"] == "no-store"
    assert signed_in.get("/api/v1/context").json()["account"] is None
    assert (login(auth.PASSWORD), login(NEW)) == (401, 200)
    assert reset(client, token).json()["code"] == "invalid_token"
    kinds = {row.kind: row.status for row in auth.letters(test_engine, EMAIL)}
    assert kinds == {"reset_link": "cancelled", "password_changed": "queued"}


def test_an_unknown_address_gets_the_same_answer_and_no_letter(test_engine: Engine) -> None:
    def shape(response) -> tuple:
        headers = {k: v for k, v in response.headers.items() if k != "x-request-id"}
        return response.status_code, response.content, headers

    client = clean_browser()
    assert shape(forgot(client, UNKNOWN)) == shape(forgot(client, EMAIL))
    assert auth.count(test_engine, "email_outbox") == 1
    assert auth.count(test_engine, "password_resets") == 1


def test_an_unknown_address_costs_the_same_encryption(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []
    encrypt = password_reset.encrypt_secret
    monkeypatch.setattr(
        password_reset,
        "encrypt_secret",
        lambda settings, value: calls.append(value) or encrypt(settings, value),
    )
    assert forgot(clean_browser(), UNKNOWN).status_code == 202
    assert len(calls) == 1


def test_a_fresh_link_is_not_replaced_but_an_older_one_is(test_engine: Engine) -> None:
    client = clean_browser()
    forgot(client)
    first = token_for(test_engine)
    forgot(client)
    assert len(auth.letters(test_engine, EMAIL)) == 1
    age(test_engine, timedelta(minutes=10))
    forgot(client)
    second = token_for(test_engine)
    assert second != first
    assert [row.status for row in auth.letters(test_engine, EMAIL)] == ["cancelled", "queued"]
    assert reset(client, first).json()["code"] == "invalid_token"
    assert reset(client, second).status_code == 204


@pytest.mark.parametrize("kind", ["expired", "forged"])
def test_a_dead_link_changes_nothing(test_engine: Engine, kind: str) -> None:
    client = clean_browser()
    forgot(client)
    token = token_for(test_engine)
    if kind == "expired":
        age(test_engine, timedelta(minutes=30))
    else:
        token = token[:-2] + ("AA" if token[-2:] != "AA" else "BB")
    response = reset(client, token)
    assert (response.status_code, response.json()["code"]) == (400, "invalid_token")
    assert login(auth.PASSWORD) == 200


def test_requests_are_limited_per_address_apart_from_sign_up_letters(test_engine: Engine) -> None:
    client = clean_browser()
    assert [forgot(client, UNKNOWN).status_code for _ in range(4)] == [202, 202, 202, 429]
    assert [forgot(client).status_code for _ in range(4)] == [202, 202, 202, 429]
    other, headers = auth.browser()
    assert auth.start(other, headers, EMAIL).status_code == 202


def test_sign_up_letters_cannot_switch_the_reset_off(test_engine: Engine) -> None:
    for _ in range(3):
        other, headers = auth.browser()
        assert auth.start(other, headers, EMAIL).status_code == 202
    assert forgot(clean_browser()).status_code == 202
    assert [row.kind for row in auth.letters(test_engine, EMAIL)] == ["reset_link"]


def test_an_exhausted_day_still_answers_202_and_keeps_the_old_link(
    test_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = clean_browser()
    forgot(client)
    token = token_for(test_engine)
    age(test_engine, timedelta(minutes=10))
    monkeypatch.setenv("MAIL_DAILY_CAP", "1")
    assert forgot(client).status_code == 202
    assert auth.count(test_engine, "password_resets") == 1
    # Counted like an unknown address, so the limit cannot tell them apart.
    assert [forgot(client).status_code for _ in range(2)] == [202, 429]
    assert reset(client, token).status_code == 204


def test_a_telegram_account_with_an_email_gets_a_password(test_engine: Engine) -> None:
    add_user(test_engine, "tg@example.test", None)
    assert login(NEW, "tg@example.test") == 401
    client = clean_browser()
    forgot(client, "tg@example.test")
    assert reset(client, token_for(test_engine, "tg@example.test")).status_code == 204
    assert login(NEW, "tg@example.test") == 200


def test_a_reset_lifts_the_sign_in_pause(test_engine: Engine) -> None:
    assert [login(NEW) for _ in range(6)] == [401] * 5 + [429]
    client = clean_browser()
    forgot(client)
    assert reset(client, token_for(test_engine)).status_code == 204
    assert login(NEW) == 200


def test_origin_is_required_and_the_flag_keeps_issued_links(
    test_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = clean_browser()
    evil = {"Origin": "https://evil.test"}
    assert client.post(FORGOT, headers=evil, json={"email": EMAIL}).status_code == 403
    forgot(client)
    token = token_for(test_engine)
    body = {"token": token, "password": NEW}
    assert client.post(RESET, headers=evil, json=body).status_code == 403
    monkeypatch.setenv("EMAIL_AUTH_ENABLED", "false")
    assert forgot(client).json()["code"] == "email_auth_disabled"
    assert reset(client, token).status_code == 204


def test_validation_errors_do_not_echo_the_token_or_password() -> None:
    client = clean_browser()
    response = client.post(RESET, headers=ORIGIN, json={"token": "a b", "password": "short-pass"})
    assert response.status_code == 422
    assert "a b" not in response.text and "short-pass" not in response.text
    assert forgot(client, "a b@example.test").json()["code"] == "invalid_email"


def test_a_stranger_cannot_leave_the_owner_without_a_link(test_engine: Engine) -> None:
    client = clean_browser()
    assert [forgot(client).status_code for _ in range(3)] == [202] * 3
    refused = forgot(client)
    assert refused.status_code == 429
    # The link issued with those requests outlives the pause.
    assert int(refused.headers["retry-after"]) <= 20 * 60
    age(test_engine, timedelta(minutes=20))
    assert reset(client, token_for(test_engine)).status_code == 204


def test_one_client_is_limited_across_addresses() -> None:
    client = clean_browser()
    statuses = [forgot(client, f"u{n}@example.test").status_code for n in range(21)]
    assert statuses == [202] * 20 + [429]


def test_a_junk_token_never_reaches_argon(monkeypatch: pytest.MonkeyPatch) -> None:
    def fail(_password: str) -> str:
        raise AssertionError("hashed for a junk token")

    monkeypatch.setattr(password_reset, "hash_password", fail)
    assert reset(clean_browser(), "junk").json()["code"] == "invalid_token"


def test_a_link_that_expires_while_hashing_is_refused(
    test_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = clean_browser()
    forgot(client)
    token = token_for(test_engine)
    real = password_reset.hash_password

    def slow(password: str) -> str:
        age(test_engine, timedelta(minutes=30))
        return real(password)

    monkeypatch.setattr(password_reset, "hash_password", slow)
    assert reset(client, token).json()["code"] == "invalid_token"
    assert login(auth.PASSWORD) == 200
