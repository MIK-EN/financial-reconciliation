"""Retention of the email auth tables."""

from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session

from english_for_developers.storage.cleanup import cleanup_expired_sessions
from english_for_developers.storage.email_cleanup import EmailCleanup, cleanup_email_rows
from english_for_developers.storage.email_models import (
    AuthThrottle,
    EmailOutbox,
    PasswordReset,
    PendingEmail,
    PendingRegistration,
    SecurityEvent,
)
from english_for_developers.storage.models import BrowserSession, User

NOW = datetime(2026, 6, 1, tzinfo=UTC)
AGES = (timedelta(0), timedelta(days=100))  # fresh, outdated


def _letter(status: str, age: timedelta, *, expired: bool = False) -> EmailOutbox:
    return EmailOutbox(
        id=uuid4(),
        kind="reset_link",
        to_email="a@example.test",
        payload=b"secret" if status in ("queued", "sending") else None,
        status=status,
        next_attempt_at=NOW,
        expires_at=NOW - timedelta(minutes=1) if expired else NOW + timedelta(hours=1),
        created_at=NOW - age,
    )


def test_cleanup_removes_only_outdated_email_rows(db_session: Session) -> None:
    user = User(id=uuid4(), email="a@example.test", email_verified_at=NOW, created_at=NOW)
    db_session.add(user)
    db_session.flush()
    for index, age in enumerate(AGES):
        stale = bool(index)
        expires = NOW - timedelta(seconds=1) if stale else NOW + timedelta(minutes=15)
        guest = BrowserSession(
            id=uuid4(),
            kind="anonymous",
            token_hash=uuid4().hex * 2,
            csrf_secret="csrf",
            created_at=NOW,
            expires_at=NOW + timedelta(days=1),
        )
        other = User(id=uuid4(), created_at=NOW)
        db_session.add_all([guest, other])
        db_session.flush()
        code = {"code_hmac": "c" * 64, "created_at": NOW, "last_sent_at": NOW}
        db_session.add_all(
            [
                PendingRegistration(
                    id=uuid4(),
                    guest_session_id=guest.id,
                    email="b@example.test",
                    password_hash="hash",
                    expires_at=expires,
                    **code,
                ),
                PendingEmail(
                    id=uuid4(),
                    user_id=other.id,
                    session_id=guest.id,
                    email="c@example.test",
                    expires_at=expires,
                    **code,
                ),
                PasswordReset(
                    id=uuid4(),
                    user_id=user.id,
                    token_hash=uuid4().hex * 2,
                    created_at=NOW,
                    expires_at=expires,
                    used_at=NOW if stale else None,
                ),
                AuthThrottle(scope="mail_to", key_hmac=str(index), window_start=NOW - age, count=1),
                _letter("sent", age),
                _letter("dead", age),
                SecurityEvent(id=uuid4(), user_id=user.id, kind="x", created_at=NOW - age),
            ]
        )
    db_session.add(
        AuthThrottle(
            scope="login_id",
            key_hmac="paused",
            window_start=NOW - AGES[1],
            count=9,
            blocked_until=NOW + timedelta(minutes=1),
        )
    )
    waiting = _letter("queued", timedelta(0), expired=True)
    db_session.add(waiting)
    db_session.flush()

    result = cleanup_expired_sessions(db_session, NOW)
    db_session.expire_all()

    assert result.email == EmailCleanup(pending=2, resets=1, throttle=1, letters=2, events=1)
    assert (waiting.status, waiting.payload) == ("cancelled", None)
    assert len(db_session.scalars(select(AuthThrottle)).all()) == 2


def test_cleanup_skips_a_row_a_request_holds(test_engine: Engine) -> None:
    old = AuthThrottle(scope="reset_to", key_hmac="held", window_start=NOW - AGES[1], count=1)
    with Session(test_engine) as db, db.begin():
        db.add(old)
    with Session(test_engine) as holder, holder.begin():
        holder.scalars(select(AuthThrottle).with_for_update()).one()
        with Session(test_engine) as db, db.begin():
            db.execute(text("SET LOCAL lock_timeout = '2s'"))
            assert cleanup_email_rows(db, NOW).throttle == 0
    with Session(test_engine) as db, db.begin():
        assert cleanup_email_rows(db, NOW).throttle == 1


def test_the_mail_check_query_runs_on_the_real_schema(db_session: Session) -> None:
    script = (Path(__file__).parents[2] / "scripts" / "vps-job.sh").read_text()
    query = script.split('  query="', 1)[1].split('"\n', 1)[0]
    # The script compares with the database clock, so the letters are of today.
    today = NOW - datetime.now(UTC)
    db_session.add_all([_letter("queued", today), _letter("dead", today)])
    db_session.flush()
    queued, _oldest, dead, signup, reset = db_session.execute(text(query)).one()
    assert (queued, dead, signup, reset) == (1, 1, 0, 0)
