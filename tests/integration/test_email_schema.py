"""Migration 0009 round trips, ON DELETE rules and constraints of the email tables."""

from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from time import monotonic, sleep
from uuid import UUID, uuid4

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import Engine, create_engine, delete, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from english_for_developers.storage.cleanup import (
    RETENTION_AFTER_EXPIRY,
    cleanup_expired_sessions,
)
from english_for_developers.storage.email_models import (
    AuthThrottle,
    EmailOutbox,
    PasswordReset,
    PendingEmail,
    PendingRegistration,
    SecurityEvent,
)
from english_for_developers.storage.models import (
    BrowserSession,
    ContentBundle,
    OnboardingRun,
    User,
)

ALEMBIC_INI = str(Path(__file__).parents[2] / "alembic.ini")
NOW = datetime(2026, 6, 1, tzinfo=UTC)
LATER = NOW + timedelta(minutes=15)
PENDING = {"code_hmac": "c" * 64, "created_at": NOW, "expires_at": LATER, "last_sent_at": NOW}


@pytest.fixture
def scratch(test_engine: Engine, monkeypatch: pytest.MonkeyPatch) -> Iterator[Engine]:
    """An empty private schema, so downgrades never touch the shared test schema."""
    schema = f"migration_{uuid4().hex}"
    url = make_url(test_engine.url).update_query_dict({"options": f"-csearch_path={schema}"})
    with test_engine.begin() as connection:
        connection.execute(text(f"CREATE SCHEMA {schema}"))
    monkeypatch.setenv("DATABASE_URL", url.render_as_string(hide_password=False))
    engine = create_engine(url)
    try:
        yield engine
    finally:
        engine.dispose()
        with test_engine.begin() as connection:
            connection.execute(text(f"DROP SCHEMA {schema} CASCADE"))


def _migrate(target: str, *, down: bool = False) -> None:
    (command.downgrade if down else command.upgrade)(Config(ALEMBIC_INI), target)


def _rows(engine: Engine, query: str) -> list[tuple[object, ...]]:
    with engine.begin() as connection:
        return [tuple(row) for row in connection.execute(text(query))]


def test_migration_round_trips_on_an_empty_database(scratch: Engine) -> None:
    _migrate("head")
    _migrate("0008_reader", down=True)
    assert _rows(scratch, "SELECT to_regclass('email_outbox')") == [(None,)]
    _migrate("head")


def test_migration_keeps_accounts_created_before_it(scratch: Engine) -> None:
    accounts = "SELECT username, password_hash FROM users ORDER BY username"
    expected = [("reader", "hash"), (None, None)]
    _migrate("0008_reader")
    with scratch.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO users (id, username, password_hash, created_at) VALUES "
                "(gen_random_uuid(), 'reader', 'hash', now()), "
                "(gen_random_uuid(), NULL, NULL, now())"
            )
        )
    for target, down in (("head", False), ("0008_reader", True), ("head", False)):
        _migrate(target, down=down)
        assert _rows(scratch, accounts) == expected


@pytest.mark.parametrize(
    ("username", "password_hash"),
    [(None, "hash"), (None, None), ("reader", "hash")],
    ids=["email-password", "telegram-email", "username-email"],
)
def test_downgrade_refuses_to_lose_email_accounts(
    scratch: Engine, username: str | None, password_hash: str | None
) -> None:
    _migrate("head")
    with Session(scratch) as session, session.begin():
        _add_user(session, username=username, password_hash=password_hash)
    with pytest.raises(RuntimeError, match="email accounts exist"):
        _migrate("0008_reader", down=True)
    assert _rows(scratch, "SELECT email FROM users") == [("a@example.test",)]
    assert _rows(scratch, "SELECT version_num FROM alembic_version") == [("0012_teacher_students",)]


def _add_user(session: Session, **fields: object) -> User:
    values = {"email": "a@example.test", "email_verified_at": NOW} | fields
    user = User(id=uuid4(), created_at=NOW, **values)
    session.add(user)
    session.flush()
    return user


def _add_session(
    session: Session, *, expires_at: datetime = LATER, user: User | None = None
) -> BrowserSession:
    row = BrowserSession(
        id=uuid4(),
        kind="anonymous" if user is None else "authenticated",
        token_hash=uuid4().hex * 2,
        user_id=None if user is None else user.id,
        csrf_secret="csrf-secret",
        created_at=NOW,
        expires_at=expires_at,
    )
    session.add(row)
    session.flush()
    return row


def _add_run(session: Session, owner: BrowserSession, expires_at: datetime) -> OnboardingRun:
    bundle = ContentBundle(
        version="email-test-v1",
        content_hash="b" * 64,
        normalization_version="surface-v1",
        policy_version="routing-v1",
        content_json={},
        created_at=NOW,
    )
    session.add(bundle)
    session.flush()
    run = OnboardingRun(
        id=uuid4(),
        anonymous_session_id=owner.id,
        content_version=bundle.version,
        normalization_version="surface-v1",
        policy_version="routing-v1",
        threshold_percent=20,
        status="active",
        revision=0,
        created_at=expires_at,
        expires_at=expires_at,
    )
    session.add(run)
    session.flush()
    return run


def _pending(guest_session_id: UUID, **fields: object) -> PendingRegistration:
    values = PENDING | {"email": "new@example.test", "password_hash": "hash"} | fields
    return PendingRegistration(id=uuid4(), guest_session_id=guest_session_id, **values)


def _pending_email(user_id: UUID, session_id: UUID) -> PendingEmail:
    return PendingEmail(
        id=uuid4(), user_id=user_id, session_id=session_id, email="b@example.test", **PENDING
    )


def _reset(user_id: UUID, **fields: object) -> PasswordReset:
    values = {"token_hash": uuid4().hex * 2, "created_at": NOW, "expires_at": LATER} | fields
    return PasswordReset(id=uuid4(), user_id=user_id, **values)


def _outbox(**fields: object) -> EmailOutbox:
    values = {
        "kind": "reset_link",
        "to_email": "a@example.test",
        "status": "queued",
        "next_attempt_at": NOW,
        "expires_at": LATER,
        "created_at": NOW,
    }
    return EmailOutbox(id=uuid4(), **(values | fields))


def test_cleanup_passes_while_email_rows_reference_expired_data(db_session: Session) -> None:
    old = NOW - RETENTION_AFTER_EXPIRY - timedelta(days=1)
    user = _add_user(db_session)
    expired_guest = _add_session(db_session, expires_at=old)
    live_guest = _add_session(db_session)
    expired_login = _add_session(db_session, expires_at=old, user=user)
    run = _add_run(db_session, expired_guest, old)
    survivor = _pending(live_guest.id, run_id=run.id)
    db_session.add_all(
        [
            survivor,
            _pending(expired_guest.id, run_id=run.id),
            _pending_email(user.id, expired_login.id),
            _reset(user.id),
        ]
    )
    db_session.flush()

    result = cleanup_expired_sessions(db_session, NOW)
    db_session.expire_all()

    assert (result.runs, result.sessions) == (1, 2)
    assert db_session.scalars(select(PendingRegistration)).all() == [survivor]
    assert survivor.run_id is None
    assert db_session.scalars(select(PendingEmail)).all() == []
    assert len(db_session.scalars(select(PasswordReset)).all()) == 1


def test_deleting_a_user_drops_tokens_and_keeps_anonymous_events(db_session: Session) -> None:
    user = _add_user(db_session)
    login = _add_session(db_session)
    event = SecurityEvent(id=uuid4(), user_id=user.id, kind="reset", created_at=NOW)
    db_session.add_all([_pending_email(user.id, login.id), _reset(user.id), event])
    db_session.flush()

    db_session.execute(delete(User).where(User.id == user.id))
    db_session.expire_all()

    assert db_session.scalars(select(PendingEmail)).all() == []
    assert db_session.scalars(select(PasswordReset)).all() == []
    assert (event.user_id, event.meta) == (None, {})


@pytest.mark.parametrize(
    "constraint",
    [
        "uq_users_email",
        "uq_pending_registrations_guest_session_id",
        "uq_pending_emails_user_id",
        "uq_password_resets_one_active",
        "uq_password_resets_token_hash",
        "ck_email_outbox_kind_valid",
        "ck_email_outbox_status_valid",
        "ck_auth_throttle_scope_valid",
        "pk_auth_throttle",
    ],
)
def test_email_tables_reject_invalid_rows(db_session: Session, constraint: str) -> None:
    user = _add_user(db_session)
    login = _add_session(db_session)
    throttle = {"key_hmac": "k" * 64, "window_start": NOW, "count": 1}
    db_session.add_all(
        [
            _pending(login.id),
            _pending_email(user.id, login.id),
            _reset(user.id, token_hash="a" * 64, used_at=NOW),
            _reset(user.id),
            AuthThrottle(scope="mail_to", **throttle),
        ]
    )
    db_session.flush()
    with pytest.raises(IntegrityError) as exc:
        if constraint == "pk_auth_throttle":
            db_session.execute(AuthThrottle.__table__.insert().values(scope="mail_to", **throttle))
        elif constraint == "uq_users_email":
            _add_user(db_session)
        else:
            db_session.add(
                {
                    "uq_pending_registrations_guest_session_id": lambda: _pending(login.id),
                    "uq_pending_emails_user_id": lambda: _pending_email(user.id, login.id),
                    "uq_password_resets_one_active": lambda: _reset(user.id),
                    "uq_password_resets_token_hash": lambda: _reset(
                        user.id, token_hash="a" * 64, used_at=NOW
                    ),
                    "ck_email_outbox_kind_valid": lambda: _outbox(kind="newsletter"),
                    "ck_email_outbox_status_valid": lambda: _outbox(status="lost"),
                    "ck_auth_throttle_scope_valid": lambda: AuthThrottle(scope="ip", **throttle),
                }[constraint]()
            )
            db_session.flush()
    assert exc.value.orig.diag.constraint_name == constraint


def test_outbox_row_requires_an_expiry_and_allows_cancelled(db_session: Session) -> None:
    db_session.add(_outbox(status="cancelled"))
    db_session.flush()
    db_session.add(_outbox(expires_at=None))
    with pytest.raises(IntegrityError) as exc:
        db_session.flush()
    assert exc.value.orig.diag.column_name == "expires_at"


def test_downgrade_sees_an_address_committed_while_it_waits(scratch: Engine) -> None:
    _migrate("head")
    with Session(scratch) as session, session.begin():
        _add_user(
            session, username="reader", password_hash="hash", email=None, email_verified_at=None
        )
    waiting = text(
        "SELECT count(*) FROM pg_locks WHERE NOT granted AND relation = to_regclass('users')"
    )
    with ThreadPoolExecutor(max_workers=1) as pool:
        with scratch.begin() as writer:
            writer.execute(
                text("UPDATE users SET email = 'a@example.test', email_verified_at = now()")
            )
            downgrade = pool.submit(_migrate, "0008_reader", down=True)
            deadline = monotonic() + 10
            with scratch.connect() as observer:
                while not observer.scalar(waiting):
                    assert monotonic() < deadline, "downgrade never waited for users"
                    observer.rollback()
                    sleep(0.05)
        with pytest.raises(RuntimeError, match="email accounts exist"):
            downgrade.result(timeout=10)
    assert _rows(scratch, "SELECT email FROM users") == [("a@example.test",)]


@pytest.mark.parametrize(
    "row",
    [
        _outbox(kind=kind)
        for kind in ("register_code", "reset_link", "password_changed", "add_email_code")
    ]
    + [_outbox(status=status) for status in ("queued", "sending", "sent", "dead", "cancelled")]
    + [
        AuthThrottle(scope=scope, key_hmac="k" * 64, window_start=NOW, count=0)
        for scope in ("mail_to", "reset_to", "mail_ip", "mail_day", "login_id")
    ],
    ids=lambda row: getattr(row, "scope", None) or f"{row.kind}-{row.status}",
)
def test_migrated_tables_accept_every_allowed_value(scratch: Engine, row: object) -> None:
    _migrate("head")
    with Session(scratch) as session, session.begin():
        session.merge(row)


@pytest.mark.parametrize(
    ("table", "column", "value"),
    [
        ("pending_registrations", "code_hmac", "'short'"),
        ("pending_registrations", "attempts", "-1"),
        ("password_resets", "token_hash", "'short'"),
        ("email_outbox", "attempts", "-1"),
        ("auth_throttle", "count", "-1"),
    ],
)
def test_migrated_tables_reject_bad_values(
    scratch: Engine, table: str, column: str, value: str
) -> None:
    _migrate("head")
    with Session(scratch) as session, session.begin():
        user = _add_user(session)
        login = _add_session(session)
        session.add_all(
            [
                _pending(login.id),
                _reset(user.id),
                _outbox(),
                AuthThrottle(scope="mail_to", key_hmac="k" * 64, window_start=NOW, count=0),
            ]
        )
    with pytest.raises(IntegrityError), scratch.begin() as connection:
        connection.execute(text(f"UPDATE {table} SET {column} = {value}"))


def test_migrated_confirmation_defaults_are_live_and_unused(scratch: Engine) -> None:
    _migrate("head")
    with Session(scratch) as session, session.begin():
        session.add(_pending(_add_session(session).id))
    assert _rows(scratch, "SELECT inert, attempts FROM pending_registrations") == [(False, 0)]
