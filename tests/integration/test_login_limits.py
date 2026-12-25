"""Sign-in by email or username and the pauses after failed attempts."""

import socket
import time
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from redis import Redis
from redis.exceptions import RedisError
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from english_for_developers.accounts import passwords, service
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


def _counters(redis: Redis) -> list[bytes]:
    return list(redis.scan_iter("login:*"))


def _end_pause(redis: Redis) -> None:
    for key in _counters(redis):
        redis.hset(key, "blocked_until", 0)


def _state(redis: Redis) -> tuple[int, float | None]:
    (key,) = _counters(redis)
    count, seen, blocked = redis.hmget(key, ["count", "seen", "blocked_until"])
    return int(count), None if blocked is None else (int(blocked) - int(seen)) / 1000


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
    test_redis: Redis,
) -> None:
    client, headers = auth.browser()
    assert [_login(client, headers, EMAIL).status_code for _ in range(5)] == [401] * 5
    refused = _login(client, headers, EMAIL, auth.PASSWORD)
    assert (refused.status_code, refused.json()["code"]) == (429, "rate_limited")
    assert 29 <= int(refused.headers["retry-after"]) <= 30
    before = _state(test_redis)
    assert _login(client, headers, EMAIL).status_code == 429
    assert _state(test_redis) == before == (5, 30.0), "waiting must not extend the pause"
    pauses = []
    for _ in range(6):
        _end_pause(test_redis)
        assert _login(client, headers, EMAIL).status_code == 401
        pauses.append(_state(test_redis)[1])
    assert pauses == [60.0, 120.0, 240.0, 480.0, 900.0, 900.0]


def test_a_success_forgets_the_failures_and_both_names_share_them(test_redis: Redis) -> None:
    client, headers = auth.browser()
    for name in (EMAIL, USERNAME, EMAIL, USERNAME):
        assert _login(client, headers, name).status_code == 401
    assert _state(test_redis)[0] == 4 and len(_counters(test_redis)) == 1
    assert _login(client, headers, EMAIL, auth.PASSWORD).status_code == 200
    assert _counters(test_redis) == []


def test_failures_are_forgotten_a_day_after_the_last_counted_one(test_redis: Redis) -> None:
    client, headers = auth.browser()
    for _ in range(5):
        _login(client, headers, EMAIL)
    (key,) = _counters(test_redis)
    day = timedelta(hours=24) // timedelta(milliseconds=1)
    assert day - 10_000 < test_redis.pttl(key) <= day
    test_redis.pexpire(key, 60_000)
    assert _login(client, headers, EMAIL).status_code == 429
    assert test_redis.pttl(key) <= 60_000, "a refusal must not keep the counter alive"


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


@pytest.mark.parametrize("redis_url", ["", "redis://127.0.0.1:1/0", "not-a-url"])
def test_without_redis_the_password_is_not_checked(
    monkeypatch: pytest.MonkeyPatch, test_engine: Engine, redis_url: str
) -> None:
    client, headers = auth.browser()
    monkeypatch.setenv("REDIS_URL", redis_url)
    monkeypatch.setattr(service, "verify_password", lambda *_: pytest.fail("checked"))

    response = _login(client, headers, EMAIL, auth.PASSWORD)

    assert (response.status_code, response.json()["code"]) == (503, "login_unavailable")
    assert auth.count(test_engine, "security_events") == 0


def test_a_counter_that_cannot_be_cleared_does_not_fail_the_sign_in(
    monkeypatch: pytest.MonkeyPatch, test_redis: Redis
) -> None:
    def refuse(*_: object) -> None:
        raise RedisError("synthetic")

    client, headers = auth.browser()
    assert _login(client, headers, EMAIL).status_code == 401
    monkeypatch.setattr(Redis, "delete", refuse)

    assert _login(client, headers, EMAIL, auth.PASSWORD).status_code == 200
    assert len(_counters(test_redis)) == 1


def test_a_busy_hasher_is_not_a_failed_attempt(
    monkeypatch: pytest.MonkeyPatch, test_redis: Redis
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
    assert _counters(test_redis) == []


def test_without_a_pepper_sign_in_needs_no_redis(
    monkeypatch: pytest.MonkeyPatch, test_redis: Redis
) -> None:
    monkeypatch.setenv("EMAIL_AUTH_ENABLED", "false")
    monkeypatch.delenv("AUTH_PEPPER")
    monkeypatch.delenv("SMTP_HOST")
    monkeypatch.setenv("REDIS_URL", "redis://127.0.0.1:1/0")
    client, headers = auth.browser()
    assert [_login(client, headers, EMAIL).status_code for _ in range(7)] == [401] * 7
    assert _login(client, headers, EMAIL, auth.PASSWORD).status_code == 200
    assert _counters(test_redis) == []


def test_a_silent_redis_refuses_the_sign_in_quickly(monkeypatch: pytest.MonkeyPatch) -> None:
    client, headers = auth.browser()
    with socket.socket() as server:
        server.bind(("127.0.0.1", 0))
        server.listen(16)
        monkeypatch.setenv("REDIS_URL", f"redis://127.0.0.1:{server.getsockname()[1]}/0")
        monkeypatch.setattr(service, "verify_password", lambda *_: pytest.fail("checked"))
        started = time.monotonic()

        response = _login(client, headers, EMAIL, auth.PASSWORD)

    assert (response.status_code, response.json()["code"]) == (503, "login_unavailable")
    assert time.monotonic() - started < 0.8, "the hashing slot is held all this time"


def test_each_counted_attempt_restarts_the_day(test_redis: Redis) -> None:
    client, headers = auth.browser()
    _login(client, headers, EMAIL)
    (key,) = _counters(test_redis)
    test_redis.pexpire(key, 60_000)

    _login(client, headers, EMAIL)

    assert test_redis.pttl(key) > 60_000
