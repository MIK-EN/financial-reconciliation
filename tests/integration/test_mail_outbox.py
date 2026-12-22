"""Queueing letters: encryption, daily capacity, cancellation, safe SQL errors."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import Engine, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from english_for_developers.email_settings import EmailSettings
from english_for_developers.mail.outbox import cancel, decrypt_secret, enqueue
from english_for_developers.storage.database import make_session_factory
from english_for_developers.storage.email_models import EmailOutbox

NOW = datetime(2026, 6, 1, tzinfo=UTC)


def _settings(cap: int = 10) -> EmailSettings:
    return EmailSettings(daily_cap=cap, outbox_key=Fernet.generate_key().decode())


def _queue(session: Session, settings: EmailSettings, **fields: object) -> bool:
    values = {
        "kind": "register_code",
        "to_email": "a@example.test",
        "secret": "042137",
        "ref_id": None,
        "expires_at": NOW + timedelta(minutes=15),
        "now": NOW,
    }
    return enqueue(session, settings, **(values | fields))


def test_the_secret_is_stored_encrypted(db_session: Session) -> None:
    settings = _settings()
    assert _queue(db_session, settings)
    row = db_session.scalars(select(EmailOutbox)).one()
    assert (row.status, row.attempts, row.next_attempt_at) == ("queued", 0, NOW)
    assert b"042137" not in row.payload
    assert decrypt_secret(settings, row.payload) == "042137"


def test_a_fifth_of_the_day_is_reserved_for_password_reset(db_session: Session) -> None:
    settings = _settings(cap=10)
    assert [_queue(db_session, settings) for _ in range(9)] == [True] * 8 + [False]
    assert not _queue(db_session, settings, kind="add_email_code")
    assert _queue(db_session, settings, kind="reset_link")
    assert _queue(db_session, settings, kind="password_changed", secret=None)
    assert not _queue(db_session, settings, kind="reset_link")
    assert len(db_session.scalars(select(EmailOutbox)).all()) == 10
    assert _queue(db_session, settings, now=NOW + timedelta(days=1))


def test_cancel_erases_only_the_unsent_letters_of_one_reference(db_session: Session) -> None:
    settings, ref = _settings(), uuid4()
    for ref_id in (ref, ref, uuid4()):
        _queue(db_session, settings, ref_id=ref_id)
    sent = db_session.scalars(select(EmailOutbox).where(EmailOutbox.ref_id == ref)).first()
    sent.status, sent.payload = "sent", None
    db_session.flush()

    cancel(db_session, ref)
    db_session.expire_all()

    rows = db_session.scalars(select(EmailOutbox)).all()
    assert sorted(row.status for row in rows) == ["cancelled", "queued", "sent"]
    assert [row.status for row in rows if row.payload is not None] == ["queued"]


def test_database_errors_do_not_repeat_parameters(test_engine: Engine) -> None:
    factory = make_session_factory(test_engine.url.render_as_string(hide_password=False))
    with factory() as session, pytest.raises(DBAPIError) as error:
        session.execute(text("SELECT 1 / 0 WHERE :email <> ''"), {"email": "secret@example.test"})
    assert "secret@example.test" not in str(error.value)
    factory.kw["bind"].dispose()
