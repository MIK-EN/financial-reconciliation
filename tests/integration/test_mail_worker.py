"""The sender against PostgreSQL and the local Mailpit trap."""

import json
import logging
import smtplib
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from threading import Barrier, Event
from urllib.parse import quote
from urllib.request import urlopen
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session, sessionmaker

from english_for_developers.email_settings import EmailSettings
from english_for_developers.mail import worker
from english_for_developers.mail.outbox import cancel, enqueue
from english_for_developers.storage.email_models import EmailOutbox

NOW = datetime(2026, 6, 1, tzinfo=UTC)
SETTINGS = EmailSettings(
    smtp_host="127.0.0.1",
    smtp_port=1025,
    smtp_tls="none",
    mail_from="no-reply@localhost.test",
    daily_cap=100,
    public_base_url="http://127.0.0.1:5173",
    outbox_key=Fernet.generate_key().decode(),
)


@pytest.fixture
def factory(test_engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(bind=test_engine, expire_on_commit=False)


def _queue(factory: sessionmaker[Session], **fields: object) -> str:
    address = f"{uuid4().hex}@example.test"
    values = {
        "kind": "register_code",
        "to_email": address,
        "secret": "042137",
        "ref_id": None,
        "expires_at": NOW + timedelta(hours=1),
        "now": NOW,
    }
    with factory() as session, session.begin():
        assert enqueue(session, SETTINGS, **(values | fields))
    return address


def _row(factory: sessionmaker[Session]) -> EmailOutbox:
    with factory() as session:
        return session.scalars(select(EmailOutbox)).one()


def _inbox(address: str) -> int:
    query = quote(f"to:{address}")
    with urlopen(f"http://127.0.0.1:8025/api/v1/search?query={query}", timeout=5) as response:
        return int(json.load(response)["messages_count"])


def _process(
    factory: sessionmaker[Session], at: datetime = NOW, send: Callable[..., None] | None = None
) -> bool:
    extra = {} if send is None else {"send": send}
    return worker.process_one(factory, SETTINGS, clock=lambda: at, **extra)


def _refuse(_settings: object, to_email: str, *_letter: str) -> None:
    raise smtplib.SMTPRecipientsRefused({to_email: (550, b"no such user")})


def test_a_queued_letter_reaches_the_inbox_and_forgets_its_secret(
    factory: sessionmaker[Session],
) -> None:
    address = _queue(factory)
    assert _process(factory)
    row = _row(factory)
    assert (row.status, row.payload, row.sent_at, row.locked_until) == ("sent", None, NOW, None)
    assert _inbox(address) == 1
    assert not _process(factory)


def test_a_failure_is_retried_later_and_logs_no_address_or_secret(
    factory: sessionmaker[Session], caplog: pytest.LogCaptureFixture
) -> None:
    address = _queue(factory)
    with caplog.at_level(logging.INFO):
        assert _process(factory, send=_refuse)
    row = _row(factory)
    assert (row.status, row.attempts) == ("queued", 1)
    assert row.next_attempt_at == NOW + timedelta(seconds=10) and row.payload is not None
    assert not _process(factory, NOW + timedelta(seconds=9))
    assert _process(factory, NOW + timedelta(seconds=10))
    assert _inbox(address) == 1
    assert "mail.retry" in caplog.text and "SMTPRecipientsRefused" in caplog.text
    assert address not in caplog.text and "042137" not in caplog.text


def test_the_sixth_failure_kills_the_letter(factory: sessionmaker[Session]) -> None:
    _queue(factory, kind="password_changed", secret=None, expires_at=NOW + timedelta(days=1))
    at = NOW
    for attempt in range(6):
        assert _process(factory, at, _refuse)
        assert _row(factory).status == ("dead" if attempt == 5 else "queued")
        at += timedelta(minutes=5)
    assert _row(factory).payload is None and not _process(factory, at, _refuse)


def test_two_live_senders_never_send_the_same_letter(factory: sessionmaker[Session]) -> None:
    addresses = [_queue(factory) for _ in range(6)]
    start = Barrier(2)

    def drain(_: int) -> None:
        start.wait(timeout=10)
        while _process(factory):
            pass

    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(drain, range(2)))
    assert [_inbox(address) for address in addresses] == [1] * 6


def test_a_crash_after_acceptance_sends_a_duplicate_once_the_lease_ends(
    factory: sessionmaker[Session],
) -> None:
    address = _queue(factory)
    letter = worker.claim(factory, NOW)
    assert letter is not None
    worker.transport.send(SETTINGS, address, "subject", "body")  # then the process dies
    assert not _process(factory, NOW + worker.LEASE - timedelta(seconds=1))
    assert _process(factory, NOW + worker.LEASE)
    assert _inbox(address) == 2 and _row(factory).attempts == 2


def test_a_crash_loop_ends_as_dead(factory: sessionmaker[Session]) -> None:
    _queue(factory)
    at = NOW
    for _ in range(worker.MAX_ATTEMPTS):
        assert worker.claim(factory, at) is not None
        at += worker.LEASE
    assert worker.claim(factory, at) is None
    assert (_row(factory).status, _row(factory).payload) == ("dead", None)


@pytest.mark.parametrize("claimed", [False, True], ids=["queued", "abandoned"])
def test_an_expired_letter_is_never_sent(factory: sessionmaker[Session], claimed: bool) -> None:
    address = _queue(factory, expires_at=NOW + timedelta(minutes=15))
    if claimed:
        assert worker.claim(factory, NOW) is not None
    assert not _process(factory, NOW + timedelta(minutes=15))
    assert (_row(factory).status, _row(factory).payload) == ("cancelled", None)
    assert _inbox(address) == 0


@pytest.mark.parametrize("fails", [False, True], ids=["delivered", "failed"])
def test_a_late_result_does_not_revive_a_cancelled_letter(
    factory: sessionmaker[Session], fails: bool
) -> None:
    ref = uuid4()
    _queue(factory, ref_id=ref)

    def replaced_meanwhile(*_letter: object) -> None:
        with factory() as session, session.begin():
            cancel(session, ref)
        if fails:
            raise OSError("connection lost")

    assert _process(factory, send=replaced_meanwhile)
    assert (_row(factory).status, _row(factory).payload) == ("cancelled", None)


def test_a_sender_that_lost_its_lease_writes_nothing(factory: sessionmaker[Session]) -> None:
    _queue(factory)

    def overtaken(*_letter: object) -> None:
        assert worker.claim(factory, NOW + worker.LEASE) is not None

    assert _process(factory, send=overtaken)
    assert (_row(factory).status, _row(factory).attempts) == ("sending", 2)


def test_without_mail_settings_the_process_only_waits(factory: sessionmaker[Session]) -> None:
    _queue(factory)
    stop = Event()
    with ThreadPoolExecutor(max_workers=1) as pool:
        running = pool.submit(worker.run, factory, EmailSettings(), stop)
        assert not running.done()
        stop.set()
        running.result(timeout=5)
    assert _row(factory).status == "queued"
