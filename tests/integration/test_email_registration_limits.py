"""Indistinguishable taken addresses, quotas, races and the hashing budget."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from statistics import median
from threading import Barrier
from time import monotonic
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from english_for_developers.accounts import passwords
from english_for_developers.accounts.mail_limits import client_key
from english_for_developers.storage.email_models import PendingRegistration
from english_for_developers.storage.models import User
from tests.integration import email_auth as auth

TAKEN, FREE = "taken@example.test", "free@example.test"


@pytest.fixture(autouse=True)
def email_auth(monkeypatch: pytest.MonkeyPatch, test_engine: Engine) -> None:
    auth.enable(monkeypatch)
    with Session(test_engine) as db, db.begin():
        now = datetime.now(UTC)
        db.add(User(id=uuid4(), email=TAKEN, email_verified_at=now, created_at=now))


def _shape(response) -> tuple:
    body = {k: v for k, v in response.json().items() if k != "request_id"}
    headers = {k: v for k, v in response.headers.items() if k != "x-request-id"}
    headers.pop("content-length")
    return response.status_code, body, headers


def _chain(engine: Engine, email: str) -> list[tuple]:
    client, headers = auth.browser()
    seen = [_shape(auth.start(client, headers, email))]
    seen.append(_shape(auth.start(client, headers, email)))
    seen.append(_shape(auth.resend(client, headers)))
    for _ in range(2):
        auth.pass_time(engine, timedelta(seconds=60))
        seen.append(_shape(auth.resend(client, headers)))
    auth.pass_time(engine, timedelta(seconds=60))
    seen.append(_shape(auth.resend(client, headers)))  # fourth letter within the hour
    for _ in range(6):
        seen.append(_shape(auth.confirm(client, headers, "000000")))
    seen.append(_shape(auth.resend(client, headers)))
    return seen


def test_a_taken_address_looks_like_a_free_one(test_engine: Engine) -> None:
    free = _chain(test_engine, FREE)
    taken = _chain(test_engine, TAKEN)
    retry = [step[1].pop("retry_after", None) for step in free]
    for step, expected in zip(taken, retry, strict=True):
        actual = step[1].pop("retry_after", None)
        assert (actual is None) == (expected is None)
        assert actual is None or abs(actual - expected) <= 2
    for step in free + taken:
        step[2].pop("retry-after", None)
    # A real code may match "000000" once in a million runs; the shapes are what matter.
    assert taken == free
    assert [step[0] for step in free] == [
        202,
        429,
        429,
        202,
        202,
        429,
        400,
        400,
        400,
        400,
        410,
        410,
        410,
    ]
    assert auth.letters(test_engine, TAKEN) == []
    assert len(auth.letters(test_engine, FREE)) == 3


def test_an_inert_registration_never_confirms(test_engine: Engine) -> None:
    client, headers = auth.browser()
    auth.start(client, headers, TAKEN)
    with Session(test_engine) as db:
        pending = db.scalars(select(PendingRegistration)).one()
        assert pending.inert
    assert auth.confirm(client, headers, "000000").json()["code"] == "invalid_code"
    assert auth.count(test_engine, "users") == 1


def test_start_takes_about_as_long_for_a_taken_address() -> None:
    times: dict[str, list[float]] = {TAKEN: [], FREE: []}
    for _ in range(3):
        for email in times:
            client, headers = auth.browser()
            started = monotonic()
            assert auth.start(client, headers, email).status_code == 202
            times[email].append(monotonic() - started)
    ratio = median(times[TAKEN]) / median(times[FREE])
    assert 0.5 < ratio < 2, ratio


def test_one_client_gets_twenty_letters_a_day(test_engine: Engine) -> None:
    client, headers = auth.browser()
    statuses = [auth.start(client, headers, f"u{n}@example.test").status_code for n in range(21)]
    assert statuses == [202] * 20 + [429]
    assert auth.count(test_engine, "email_outbox") == 20
    with Session(test_engine) as db:
        assert db.scalars(select(PendingRegistration.email)).one() == "u19@example.test"


def test_one_address_gets_three_letters_an_hour(test_engine: Engine) -> None:
    statuses = []
    for _ in range(4):
        client, headers = auth.browser()
        statuses.append(auth.start(client, headers, FREE).status_code)
    assert statuses == [202, 202, 202, 429]
    assert len(auth.letters(test_engine, FREE)) == 3


@pytest.mark.parametrize("email", [FREE, TAKEN])
def test_an_exhausted_day_refuses_both_alike(
    monkeypatch: pytest.MonkeyPatch, test_engine: Engine, email: str
) -> None:
    monkeypatch.setenv("MAIL_DAILY_CAP", "2")  # one for sign-up, one reserved
    client, headers = auth.browser()
    assert auth.start(client, headers, email).status_code == 202
    other, other_headers = auth.browser()
    refused = auth.start(other, other_headers, "next@example.test")
    assert (refused.status_code, refused.json()["code"]) == (503, "mail_unavailable")
    assert auth.count(test_engine, "pending_registrations") == 1


def test_client_addresses_are_grouped() -> None:
    assert client_key("203.0.113.7") == "203.0.113.7"
    assert client_key("2001:db8:1:2::1") == client_key("2001:db8:1:2:ffff::9")
    assert client_key("2001:db8:1:3::1") != client_key("2001:db8:1:2::1")
    assert client_key("testclient") == "testclient"
    assert client_key("::ffff:203.0.113.7") == "203.0.113.7"


def _parallel(calls: list) -> list:
    barrier = Barrier(len(calls))

    def run(call):
        barrier.wait(timeout=10)
        return call()

    with ThreadPoolExecutor(max_workers=len(calls)) as pool:
        return list(pool.map(run, calls))


def _copy(client: TestClient) -> TestClient:
    other = TestClient(client.app, base_url="http://testserver")
    other.cookies.update(client.cookies)
    return other


def test_parallel_confirms_create_one_account(test_engine: Engine) -> None:
    client, headers = auth.browser()
    auth.start(client, headers, FREE)
    code = auth.code_for(test_engine, FREE)
    tabs = [_copy(client) for _ in range(4)]
    statuses = [
        r.status_code for r in _parallel([lambda t=t: auth.confirm(t, headers, code) for t in tabs])
    ]
    assert statuses.count(201) == 1 and max(statuses) < 500
    assert auth.count(test_engine, "users") == 2


def test_two_browsers_confirming_one_address_create_one_account(test_engine: Engine) -> None:
    calls = []
    for _ in range(2):
        client, headers = auth.browser()
        auth.start(client, headers, FREE)
        code = auth.code_for(test_engine, FREE)
        calls.append(lambda c=client, h=headers, code=code: auth.confirm(c, h, code))
    responses = _parallel(calls)
    assert sorted(r.status_code for r in responses) == [201, 400]
    assert [r.json()["code"] for r in responses if r.status_code == 400] == ["invalid_code"]
    assert auth.count(test_engine, "users") == 2


def test_parallel_guesses_cannot_exceed_five_comparisons(test_engine: Engine) -> None:
    client, headers = auth.browser()
    auth.start(client, headers, FREE)
    code = auth.code_for(test_engine, FREE)
    tabs = [_copy(client) for _ in range(12)]
    responses = _parallel([lambda t=t: auth.confirm(t, headers, auth.wrong(code)) for t in tabs])
    codes = [r.json()["code"] for r in responses]
    assert codes.count("invalid_code") == 4 and codes.count("code_expired") == 8
    with Session(test_engine) as db:
        assert db.scalars(select(PendingRegistration.attempts)).one() == 5


def test_a_saturated_hasher_answers_busy(
    monkeypatch: pytest.MonkeyPatch, test_engine: Engine
) -> None:
    monkeypatch.setattr(passwords, "SLOT_WAIT_SECONDS", 0.1)
    client, headers = auth.browser()
    for _ in range(4):
        assert passwords._SLOTS.acquire(timeout=1)
    try:
        response = auth.start(client, headers, FREE)
    finally:
        for _ in range(4):
            passwords._SLOTS.release()
    assert (response.status_code, response.json()["code"]) == (503, "busy")
    assert auth.count(test_engine, "pending_registrations") == 0
    assert auth.count(test_engine, "auth_throttle") == 0
    assert auth.start(client, headers, FREE).status_code == 202
