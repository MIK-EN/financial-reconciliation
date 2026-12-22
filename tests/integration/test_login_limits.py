"""Sign-in by email or username and the pauses after failed attempts."""

from datetime import UTC, datetime, timedelta
from threading import Thread
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, event, text
from sqlalchemy.orm import Session

from english_for_developers.accounts import passwords
from english_for_developers.accounts.passwords import hash_password
from english_for_developers.storage.models import User
from tests.integration import email_auth as auth
from tests.integration import test_email_registration_limits as limits

EMAIL, USERNAME = "reader@example.test", "reader_one"
WRONG = "another synthetic password"


@pytest.fixture(autouse=True)
def account(monkeypatch: pytest.MonkeyPatch, test_engine: Engine) -> None:
    auth.enable(monkeypatch)
    now = datetime.now(UTC)
    with Session(test_engine) as db, db.begin():
        db.add(
            User(
                id=uuid4(),
                username=USERNAME,
                email=EMAIL,
                email_verified_at=now,
                password_hash=hash_password(auth.PASSWORD),
                created_at=now,
            )
        )


def _login(client: TestClient, headers: dict, identifier: str, password: str = WRONG):
    return client.post(
        "/api/v1/auth/login",
        headers=headers,
        json={"identifier": identifier, "password": password},
    )


def _end_pause(engine: Engine) -> None:
    with engine.begin() as connection:
        connection.execute(text("UPDATE auth_throttle SET blocked_until = now()"))


def _state(engine: Engine) -> tuple[int, float | None]:
    with engine.connect() as connection:
        count, pause = connection.execute(
            text(
                "SELECT count, extract(epoch FROM blocked_until - window_start) "
                "FROM auth_throttle WHERE scope = 'login_id'"
            )
        ).one()
    return count, None if pause is None else float(pause)


@pytest.mark.parametrize("identifier", [" READER@Example.test ", "Reader_One"])
def test_email_and_username_both_sign_in(identifier: str) -> None:
    client, headers = auth.browser()
    response = _login(client, headers, identifier, auth.PASSWORD)
    assert response.status_code == 200 and response.json()["username"] == USERNAME


def test_the_old_username_field_still_works_and_one_name_is_required() -> None:
    client, headers = auth.browser()
    url = "/api/v1/auth/login"
    old = {"username": USERNAME, "password": auth.PASSWORD}
    assert client.post(url, headers=headers, json=old).status_code == 200
    for body in (
        {"password": auth.PASSWORD},
        old | {"identifier": EMAIL},
        {"identifier": "a b@example.test", "password": auth.PASSWORD},
        {"username": EMAIL, "password": auth.PASSWORD},
    ):
        response = client.post(url, headers=headers, json=body)
        assert response.status_code == 422
        assert auth.PASSWORD not in response.text and "@example.test" not in response.text


def test_pauses_start_after_five_failures_double_and_stop_at_fifteen_minutes(
    test_engine: Engine,
) -> None:
    client, headers = auth.browser()
    assert [_login(client, headers, EMAIL).status_code for _ in range(5)] == [401] * 5
    refused = _login(client, headers, EMAIL, auth.PASSWORD)
    assert (refused.status_code, refused.json()["code"]) == (429, "rate_limited")
    assert 29 <= int(refused.headers["retry-after"]) <= 30
    before = _state(test_engine)
    assert _login(client, headers, EMAIL).status_code == 429
    assert _state(test_engine) == before == (5, 30.0), "waiting must not extend the pause"
    pauses = []
    for _ in range(6):
        _end_pause(test_engine)
        assert _login(client, headers, EMAIL).status_code == 401
        pauses.append(_state(test_engine)[1])
    assert pauses == [60.0, 120.0, 240.0, 480.0, 900.0, 900.0]


def test_a_success_forgets_the_failures_and_both_names_share_them(test_engine: Engine) -> None:
    client, headers = auth.browser()
    for name in (EMAIL, USERNAME, EMAIL, USERNAME):
        assert _login(client, headers, name).status_code == 401
    assert _state(test_engine)[0] == 4 and auth.count(test_engine, "auth_throttle") == 1
    assert _login(client, headers, EMAIL, auth.PASSWORD).status_code == 200
    assert auth.count(test_engine, "auth_throttle") == 0


def test_old_failures_are_forgotten_after_a_day(test_engine: Engine) -> None:
    client, headers = auth.browser()
    for _ in range(5):
        _login(client, headers, EMAIL)
    with test_engine.begin() as connection:
        connection.execute(
            text("UPDATE auth_throttle SET window_start = window_start - :day"),
            {"day": timedelta(hours=24)},
        )
    assert _login(client, headers, EMAIL).status_code == 401
    assert _state(test_engine) == (1, None)


def test_an_unknown_name_and_a_passwordless_account_answer_like_a_wrong_password(
    test_engine: Engine,
) -> None:
    now = datetime.now(UTC)
    with Session(test_engine) as db, db.begin():
        db.add(User(id=uuid4(), email="tg@example.test", email_verified_at=now, created_at=now))
    seen = []
    for name in (EMAIL, "nobody@example.test", "tg@example.test", "absent_user"):
        client, headers = auth.browser()
        statuses = [_login(client, headers, name).status_code for _ in range(6)]
        body = _login(client, headers, name).json()
        seen.append((statuses, body["code"], body["message"]))
    assert seen == [([401] * 5 + [429], "rate_limited", "Too many requests")] * 4


def test_parallel_guesses_cannot_exceed_five_checks(test_engine: Engine) -> None:
    client, headers = auth.browser()
    tabs = [limits._copy(client) for _ in range(10)]
    statuses = [
        r.status_code
        for r in limits._parallel([lambda t=t: _login(t, headers, EMAIL) for t in tabs])
    ]
    assert sorted(statuses) == [401] * 5 + [429] * 5


def test_a_success_elsewhere_cannot_remove_the_counter_mid_attempt(test_engine: Engine) -> None:
    client, headers = auth.browser()
    assert _login(client, headers, EMAIL).status_code == 401
    deleting: list[Thread] = []

    def delete_counter() -> None:
        with test_engine.begin() as connection:
            connection.execute(text("DELETE FROM auth_throttle"))

    def after_insert(_conn: object, _cursor: object, statement: str, *_args: object) -> None:
        if statement.startswith("INSERT INTO auth_throttle") and not deleting:
            deleting.append(Thread(target=delete_counter))
            deleting[0].start()
            deleting[0].join(timeout=0.5)  # Blocked while the row is locked.

    event.listen(Engine, "after_cursor_execute", after_insert)
    try:
        response = _login(client, headers, EMAIL)
    finally:
        event.remove(Engine, "after_cursor_execute", after_insert)
    deleting[0].join(timeout=5)
    assert response.status_code == 401


def test_a_busy_hasher_is_not_a_failed_attempt(
    monkeypatch: pytest.MonkeyPatch, test_engine: Engine
) -> None:
    monkeypatch.setattr(passwords, "SLOT_WAIT_SECONDS", 0.1)
    client, headers = auth.browser()
    for _ in range(4):
        assert passwords._SLOTS.acquire(timeout=1)
    try:
        response = _login(client, headers, EMAIL)
    finally:
        for _ in range(4):
            passwords._SLOTS.release()
    assert (response.status_code, response.json()["code"]) == (503, "busy")
    assert auth.count(test_engine, "auth_throttle") == 0


def test_without_a_pepper_sign_in_works_without_the_limit(
    monkeypatch: pytest.MonkeyPatch, test_engine: Engine
) -> None:
    monkeypatch.setenv("EMAIL_AUTH_ENABLED", "false")
    monkeypatch.delenv("AUTH_PEPPER")
    monkeypatch.delenv("SMTP_HOST")
    client, headers = auth.browser()
    assert [_login(client, headers, EMAIL).status_code for _ in range(7)] == [401] * 7
    assert _login(client, headers, EMAIL, auth.PASSWORD).status_code == 200
    assert auth.count(test_engine, "auth_throttle") == 0
