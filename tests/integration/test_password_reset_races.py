"""Parallel forgot, reset and sign-in leave no session on the old password."""

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from threading import Thread, Timer
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, event, select, text
from sqlalchemy.orm import Session

from english_for_developers.accounts import service
from english_for_developers.storage.models import BrowserSession, User
from tests.integration import email_auth as auth
from tests.integration import test_email_registration_limits as limits
from tests.integration import test_password_reset as base

account = base.account


def _live_sessions(engine: Engine) -> int:
    with engine.connect() as connection:
        return connection.execute(
            text(
                "SELECT count(*) FROM browser_sessions "
                "WHERE kind = 'authenticated' AND revoked_at IS NULL"
            )
        ).scalar_one()


def test_parallel_forgot_creates_one_link(test_engine: Engine) -> None:
    clients = [base.clean_browser() for _ in range(3)]
    responses = limits._parallel([lambda c=c: base.forgot(c) for c in clients])
    assert [r.status_code for r in responses] == [202] * 3
    assert auth.count(test_engine, "password_resets") == 1
    assert auth.count(test_engine, "email_outbox") == 1


def test_parallel_resets_spend_the_link_once(test_engine: Engine) -> None:
    base.forgot(base.clean_browser())
    token = base.token_for(test_engine)
    clients = [base.clean_browser() for _ in range(3)]
    responses = limits._parallel([lambda c=c: base.reset(c, token) for c in clients])
    assert sorted(r.status_code for r in responses) == [204, 400, 400]


def test_forgot_during_reset_leaves_no_usable_old_link(test_engine: Engine) -> None:
    base.forgot(base.clean_browser())
    token = base.token_for(test_engine)
    base.age(test_engine, timedelta(minutes=10))
    first, second = base.clean_browser(), base.clean_browser()
    reset, forgot = limits._parallel(
        [lambda: base.reset(first, token), lambda: base.forgot(second)]
    )
    assert forgot.status_code == 202 and reset.status_code in (204, 400)
    with test_engine.connect() as connection:
        active = connection.execute(
            text("SELECT count(*) FROM password_resets WHERE used_at IS NULL")
        ).scalar_one()
    assert active <= 1
    assert base.reset(base.clean_browser(), token).status_code == 400


def test_a_sign_in_that_checked_the_old_password_gets_no_session(
    test_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    base.forgot(base.clean_browser())
    token = base.token_for(test_engine)
    other = base.clean_browser()
    issue = service.issue_session_token

    def reset_then_issue() -> str:
        assert base.reset(other, token).status_code == 204
        return issue()

    # Between the password check and the transaction that creates the session.
    monkeypatch.setattr(service, "issue_session_token", reset_then_issue)
    assert base.login(auth.PASSWORD) == 401
    assert _live_sessions(test_engine) == 0


def test_a_session_created_while_reset_takes_its_locks_is_ended_too(test_engine: Engine) -> None:
    client = base.clean_browser()
    base.forgot(client)
    token = base.token_for(test_engine)
    with Session(test_engine) as db:
        user_id = db.scalars(select(User.id)).one()
    added: list[int] = []

    def add_session() -> None:
        now = datetime.now(UTC)
        with Session(test_engine) as db, db.begin():
            db.add(
                BrowserSession(
                    id=uuid4(),
                    kind="authenticated",
                    user_id=user_id,
                    token_hash=uuid4().hex * 2,
                    csrf_secret="csrf",
                    created_at=now,
                    expires_at=now + timedelta(days=1),
                )
            )

    def after_lock(_conn: object, _cursor: object, statement: str, *_args: object) -> None:
        sessions_locked = "FROM browser_sessions" in statement and "FOR UPDATE" in statement
        if sessions_locked and not added:
            added.append(1)
            add_session()

    event.listen(Engine, "after_cursor_execute", after_lock)
    try:
        response = base.reset(client, token)
    finally:
        event.remove(Engine, "after_cursor_execute", after_lock)
    assert added and response.status_code == 204
    assert _live_sessions(test_engine) == 0


@contextmanager
def _meanwhile(marker: str, action: Callable[[], object]) -> Iterator[list[bool]]:
    """Run `action` in a thread right after the first statement containing `marker`.

    The request then waits briefly: with the lock in place the action blocks
    until the request commits, without it the action gets in between.
    """
    started: list[Thread] = []
    blocked: list[bool] = []

    def hook(_conn: object, _cursor: object, statement: str, *_args: object) -> None:
        if marker in statement and not started:
            started.append(Thread(target=action))
            started[0].start()
            started[0].join(timeout=1)
            blocked.append(started[0].is_alive())

    event.listen(Engine, "after_cursor_execute", hook)
    try:
        yield blocked
    finally:
        event.remove(Engine, "after_cursor_execute", hook)
    started[0].join(timeout=10)


def _new_session(engine: Engine, user_id: UUID) -> UUID:
    now = datetime.now(UTC)
    session_id = uuid4()
    with Session(engine) as db, db.begin():
        db.add(
            BrowserSession(
                id=session_id,
                kind="authenticated",
                user_id=user_id,
                token_hash=uuid4().hex * 2,
                csrf_secret="csrf",
                created_at=now,
                expires_at=now + timedelta(days=1),
            )
        )
    return session_id


def _user_id(engine: Engine) -> UUID:
    with Session(engine) as db:
        return db.scalars(select(User.id)).one()


def test_no_session_can_appear_after_reset_listed_them(test_engine: Engine) -> None:
    client = base.clean_browser()
    base.forgot(client)
    token, user_id = base.token_for(test_engine), _user_id(test_engine)
    with _meanwhile("NOWAIT", lambda: _new_session(test_engine, user_id)) as blocked:
        assert base.reset(client, token).status_code == 204
    # The user row stays locked until commit: a sign-in cannot slip past the list.
    assert blocked == [True]


def test_a_parallel_forgot_waits_for_the_first_one(test_engine: Engine) -> None:
    second: list[int] = []
    client, other = base.clean_browser(), base.clean_browser()
    with _meanwhile("FROM password_resets", lambda: second.append(base.forgot(other).status_code)):
        first = base.forgot(client).status_code
    assert (first, second) == (202, [202])
    assert auth.count(test_engine, "password_resets") == 1


def test_a_new_session_busy_elsewhere_is_retried_and_ended(test_engine: Engine) -> None:
    client = base.clean_browser()
    base.forgot(client)
    token, user_id = base.token_for(test_engine), _user_id(test_engine)
    holder = test_engine.connect()
    release = Timer(0.5, holder.close)
    added: list[UUID] = []
    attempts: list[str] = []

    def hook(_conn: object, _cursor: object, statement: str, *_args: object) -> None:
        if "FROM browser_sessions" not in statement or "FOR UPDATE" not in statement:
            return
        if "NOWAIT" in statement:
            attempts.append(statement)
        elif not added:
            added.append(_new_session(test_engine, user_id))
            holder.execute(
                text("SELECT 1 FROM browser_sessions WHERE id = :id FOR UPDATE"),
                {"id": added[0]},
            )
            release.start()

    event.listen(Engine, "after_cursor_execute", hook)
    try:
        response = base.reset(client, token)
    finally:
        event.remove(Engine, "after_cursor_execute", hook)
        release.join(timeout=5)
    # The first NOWAIT fails and raises before the hook; the retry succeeds.
    assert response.status_code == 204 and len(attempts) == 1
    assert _live_sessions(test_engine) == 0
