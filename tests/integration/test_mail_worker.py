"""The sender against PostgreSQL and the local Mailpit trap."""

import json
import logging
import os
import smtplib
import ssl
import subprocess
import sys
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from threading import Barrier, Event
from time import monotonic, sleep
from urllib.parse import quote
from urllib.request import urlopen
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import Engine, create_engine, select
from sqlalchemy.orm import Session, sessionmaker

from english_for_developers.email_settings import EmailSettings
from english_for_developers.mail import worker
from english_for_developers.mail.outbox import cancel, enqueue
from english_for_developers.storage.email_models import EmailOutbox

NOW = datetime(2026, 6, 1, tzinfo=UTC)
LATER = NOW + timedelta(hours=1)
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


def _message(address: str) -> dict[str, str]:
    base = "http://127.0.0.1:8025/api/v1"
    with urlopen(f"{base}/search?query={quote(f'to:{address}')}", timeout=5) as response:
        found = json.load(response)["messages"][0]["ID"]
    with urlopen(f"{base}/message/{found}", timeout=5) as response:
        return dict(json.load(response))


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


def test_without_mail_settings_nothing_is_sent_but_old_secrets_are_erased(
    factory: sessionmaker[Session],
) -> None:
    _queue(factory, expires_at=NOW)
    _queue(factory, expires_at=datetime.now(UTC) + timedelta(days=1))
    stop = Event()
    with ThreadPoolExecutor(max_workers=1) as pool:
        running = pool.submit(worker.run, factory, EmailSettings(), stop)
        sleep(0.3)
        assert not running.done()
        stop.set()
        running.result(timeout=5)
    with factory() as session:
        rows = session.scalars(select(EmailOutbox).order_by(EmailOutbox.expires_at)).all()
    assert [(row.status, row.payload is None) for row in rows] == [
        ("cancelled", True),
        ("queued", False),
    ]


def test_run_sends_the_queue_until_stopped(factory: sessionmaker[Session], tmp_path: Path) -> None:
    address = _queue(factory, expires_at=datetime.now(UTC) + timedelta(days=1))
    stop = Event()
    with ThreadPoolExecutor(max_workers=1) as pool:
        heartbeat = tmp_path / "alive"
        running = pool.submit(worker.run, factory, SETTINGS, stop, heartbeat=heartbeat)
        deadline = monotonic() + 10
        while not _inbox(address) and monotonic() < deadline:
            sleep(0.05)
        stop.set()
        running.result(timeout=5)
    assert _inbox(address) == 1 and heartbeat.exists()


@pytest.mark.parametrize("expired", [False, True], ids=["claim", "expiry"])
def test_a_row_locked_elsewhere_is_skipped_without_waiting(
    factory: sessionmaker[Session], expired: bool
) -> None:
    _queue(factory, now=NOW - timedelta(seconds=1), expires_at=NOW if expired else LATER)
    address = _queue(factory)
    # The pool is outside the holder: the lock is released before waiting for the thread.
    with ThreadPoolExecutor(max_workers=1) as pool, factory() as holder, holder.begin():
        holder.scalars(
            select(EmailOutbox).where(EmailOutbox.to_email != address).with_for_update()
        ).one()
        letter = pool.submit(worker.claim, factory, NOW).result(timeout=5)
    assert letter is not None and letter.to_email == address


def test_the_envelope_goes_to_the_queued_address_only(factory: sessionmaker[Session]) -> None:
    victim = f"{uuid4().hex}@example.test"
    crafted = f"group:{victim}"
    with pytest.raises(ValueError):
        worker.transport.send(SETTINGS, crafted, "subject", "body")
    assert _inbox(victim) == 0


def test_the_letter_has_a_date_and_a_stable_message_id(factory: sessionmaker[Session]) -> None:
    address = _queue(factory)
    assert _process(factory)
    message = _message(address)
    assert message["MessageID"] == f"{_row(factory).id}@localhost.test"
    assert message["Date"] and "042137" in message["Text"]


@pytest.mark.parametrize(
    ("tls", "user", "error"),
    [
        ("starttls", "", smtplib.SMTPNotSupportedError),
        ("ssl", "", ssl.SSLError),
        ("none", "mailer", smtplib.SMTPNotSupportedError),
    ],
    ids=["starttls-is-required", "ssl-is-used", "login-is-attempted"],
)
def test_a_server_without_the_requested_protection_gets_no_letter(
    tls: str, user: str, error: type[Exception]
) -> None:
    address = f"{uuid4().hex}@example.test"
    settings = replace(
        SETTINGS, smtp_tls=tls, smtp_user=user, smtp_password="secret" if user else ""
    )
    with pytest.raises(error):
        worker.transport.send(settings, address, "subject", "body")
    assert _inbox(address) == 0


def test_a_refused_recipient_logs_the_reply_code(
    factory: sessionmaker[Session], caplog: pytest.LogCaptureFixture
) -> None:
    _queue(factory)
    with caplog.at_level(logging.WARNING):
        assert _process(factory, send=_refuse)
    assert "code=550" in caplog.text and "no such user" not in caplog.text


def test_the_process_stops_on_sigterm(test_engine: Engine) -> None:
    environ = os.environ | {
        "DATABASE_URL": test_engine.url.render_as_string(hide_password=False),
        "EMAIL_AUTH_ENABLED": "false",
        "SMTP_HOST": "",
    }
    command = [sys.executable, "-m", "english_for_developers.cli", "mail", "run"]
    process = subprocess.Popen(command, env=environ, stderr=subprocess.PIPE, text=True)
    try:
        assert process.stderr is not None
        assert "mail.disabled" in process.stderr.readline()
        process.terminate()
        assert process.wait(timeout=10) == 0
    finally:
        process.kill()
        process.communicate()


def test_a_failing_database_leaves_no_heartbeat(tmp_path: Path) -> None:
    broken = sessionmaker(
        bind=create_engine("postgresql+psycopg://x:x@127.0.0.1:1/x?connect_timeout=1")
    )
    stop, heartbeat = Event(), tmp_path / "alive"
    with ThreadPoolExecutor(max_workers=1) as pool:
        running = pool.submit(worker.run, broken, SETTINGS, stop, heartbeat=heartbeat)
        sleep(0.5)
        stop.set()
        running.result(timeout=10)
    assert not heartbeat.exists()
