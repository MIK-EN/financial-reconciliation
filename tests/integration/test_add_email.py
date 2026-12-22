"""A signed-in account adds an email: checks, taken addresses and races."""

import logging
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session

from english_for_developers.accounts.passwords import hash_password
from english_for_developers.storage.models import User
from tests.integration import email_auth as auth
from tests.integration import test_email_registration_limits as limits

START, CONFIRM = "/api/v1/account/email/start", "/api/v1/account/email/confirm"
EMAIL, TAKEN = "reader@example.test", "taken@example.test"
USERNAME = "reader_one"


@pytest.fixture(autouse=True)
def accounts(monkeypatch: pytest.MonkeyPatch, test_engine: Engine) -> None:
    auth.enable(monkeypatch)
    now = datetime.now(UTC)
    with Session(test_engine) as db, db.begin():
        db.add(
            User(
                id=uuid4(),
                username=USERNAME,
                password_hash=hash_password(auth.PASSWORD),
                created_at=now,
            )
        )
        db.add(User(id=uuid4(), email=TAKEN, email_verified_at=now, created_at=now))


def signed_in() -> tuple[TestClient, dict[str, str]]:
    client, headers = auth.browser()
    body = {"identifier": USERNAME, "password": auth.PASSWORD}
    response = client.post("/api/v1/auth/login", headers=headers, json=body)
    assert response.status_code == 200
    return client, {**headers, "X-CSRF-Token": response.json()["csrf_token"]}


def start(client: TestClient, headers: dict, email: str = EMAIL):
    return client.post(START, headers=headers, json={"email": email})


def confirm(client: TestClient, headers: dict, code: str):
    return client.post(CONFIRM, headers=headers, json={"code": code})


def age(engine: Engine, amount: timedelta) -> None:
    with engine.begin() as connection:
        connection.execute(
            text(
                "UPDATE pending_emails SET created_at = created_at - :a, "
                "expires_at = expires_at - :a, last_sent_at = last_sent_at - :a"
            ),
            {"a": amount},
        )


def stored_email(engine: Engine) -> str | None:
    with Session(engine) as db:
        return db.scalars(select(User.email).where(User.username == USERNAME)).one()


def events(engine: Engine) -> list[tuple[str, dict]]:
    with engine.connect() as connection:
        rows = connection.execute(
            text("SELECT kind, meta FROM security_events ORDER BY created_at")
        )
        return [(row.kind, row.meta) for row in rows]


def test_the_code_attaches_the_address_once(test_engine: Engine) -> None:
    client, headers = signed_in()
    started = start(client, headers, " Reader@Example.TEST ")
    assert (started.status_code, started.json()) == (202, {"expires_in": 900, "resend_after": 60})
    assert started.headers["cache-control"] == "no-store"
    assert stored_email(test_engine) is None
    assert [row.kind for row in auth.letters(test_engine, EMAIL)] == ["add_email_code"]
    code = auth.code_for(test_engine, EMAIL)

    done = confirm(client, headers, code)

    assert (done.status_code, done.json()) == (200, {"email": EMAIL})
    assert stored_email(test_engine) == EMAIL
    assert confirm(client, headers, code).json()["code"] == "email_already_set"
    assert start(client, headers, "x@example.test").json()["code"] == "email_already_set"
    assert [kind for kind, _ in events(test_engine)] == [
        "auth.email.started",
        "auth.email.confirmed",
    ]


@pytest.mark.parametrize(
    ("change", "status", "code"),
    [
        ({"Origin": "https://evil.test"}, 403, "origin_not_allowed"),
        ({"X-CSRF-Token": "wrong"}, 403, "csrf_not_allowed"),
    ],
)
def test_both_steps_check_origin_and_csrf(
    test_engine: Engine, change: dict, status: int, code: str
) -> None:
    client, headers = signed_in()
    refused = start(client, headers | change)
    assert (refused.status_code, refused.json()["code"]) == (status, code)
    start(client, headers)
    response = confirm(client, headers | change, auth.code_for(test_engine, EMAIL))
    assert (response.status_code, response.json()["code"]) == (status, code)
    assert stored_email(test_engine) is None


def test_a_guest_cannot_add_an_email() -> None:
    client, headers = auth.browser()
    assert start(client, headers).status_code == 401
    assert confirm(client, headers, "000000").status_code == 401


def test_a_taken_address_looks_like_a_free_one(test_engine: Engine) -> None:
    def chain(email: str) -> list[tuple[int, str | None]]:
        client, headers = signed_in()
        seen = [start(client, headers, email), start(client, headers, email)]
        seen += [confirm(client, headers, "000000") for _ in range(6)]
        return [(r.status_code, r.json().get("code")) for r in seen]

    free = chain(EMAIL)
    assert chain(TAKEN) == free
    assert [status for status, _ in free] == [202, 429, 400, 400, 400, 400, 410, 410]
    assert auth.letters(test_engine, TAKEN) == []


def test_the_code_is_bound_to_the_session_and_expires(test_engine: Engine) -> None:
    client, headers = signed_in()
    start(client, headers)
    code = auth.code_for(test_engine, EMAIL)
    other, other_headers = signed_in()
    assert confirm(other, other_headers, code).json()["code"] == "code_expired"
    age(test_engine, timedelta(minutes=15))
    assert confirm(client, headers, code).json()["code"] == "code_expired"
    assert stored_email(test_engine) is None


def test_parallel_confirms_of_two_sessions_set_one_address(test_engine: Engine) -> None:
    first, second = signed_in(), signed_in()
    start(*first)
    code_one = auth.code_for(test_engine, EMAIL)
    start(*second, "second@example.test")  # replaces the first pending row
    code_two = auth.code_for(test_engine, "second@example.test")
    responses = limits._parallel(
        [lambda: confirm(*first, code_one), lambda: confirm(*second, code_two)]
    )
    assert max(r.status_code for r in responses) < 500
    assert [r.status_code for r in responses].count(200) == 1
    assert stored_email(test_engine) == "second@example.test"


def test_an_address_confirmed_elsewhere_meanwhile_is_refused(
    test_engine: Engine, caplog: pytest.LogCaptureFixture
) -> None:
    client, headers = signed_in()
    start(client, headers)
    code = auth.code_for(test_engine, EMAIL)
    now = datetime.now(UTC)
    with Session(test_engine) as db, db.begin():
        db.add(User(id=uuid4(), email=EMAIL, email_verified_at=now, created_at=now))
    caplog.set_level(logging.INFO)
    response = confirm(client, headers, code)
    assert (response.status_code, response.json()["code"]) == (400, "invalid_code")
    assert stored_email(test_engine) is None
    # The rolled back confirmation is neither stored nor logged; the refusal is.
    assert [kind for kind, _ in events(test_engine)][-1] == "auth.email.failed"
    assert "auth.email.confirmed" not in caplog.text and "auth.email.failed" in caplog.text


def test_a_wrong_code_is_recorded_and_a_lost_journal_changes_no_answer(
    test_engine: Engine,
) -> None:
    client, headers = signed_in()
    start(client, headers)
    code = auth.code_for(test_engine, EMAIL)
    assert confirm(client, headers, auth.wrong(code)).status_code == 400
    assert events(test_engine)[-1][0] == "auth.email.failed"
    with test_engine.begin() as connection:
        connection.execute(text("ALTER TABLE security_events RENAME TO security_events_away"))
    try:
        assert confirm(client, headers, auth.wrong(code)).json()["code"] == "invalid_code"
        other, other_headers = auth.browser()
        body = {"identifier": USERNAME, "password": "wrong synthetic password"}
        refused = other.post("/api/v1/auth/login", headers=other_headers, json=body)
        assert refused.status_code == 401
    finally:
        with test_engine.begin() as connection:
            connection.execute(text("ALTER TABLE security_events_away RENAME TO security_events"))


def test_a_refused_start_logs_nothing_that_did_not_happen(
    test_engine: Engine, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    client, headers = signed_in()
    monkeypatch.setenv("MAIL_DAILY_CAP", "1")
    caplog.set_level(logging.INFO)
    assert start(client, headers).json()["code"] == "mail_unavailable"
    assert events(test_engine)[-1:] != [("auth.email.started", {})]
    assert "auth.email.started" not in caplog.text


def test_the_flag_stops_new_codes_only(
    test_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, headers = signed_in()
    start(client, headers)
    code = auth.code_for(test_engine, EMAIL)
    monkeypatch.setenv("EMAIL_AUTH_ENABLED", "false")
    assert start(client, headers, "x@example.test").json()["code"] == "email_auth_disabled"
    assert confirm(client, headers, code).status_code == 200
