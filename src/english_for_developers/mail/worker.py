"""Send queued letters: claim under a lease, deliver, record the outcome.

Delivery is at least once: a process that dies after the server accepted the
letter leaves the lease to expire, and the letter is sent again.
"""

import logging
import smtplib
import tempfile
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from threading import Event
from uuid import UUID

from sqlalchemy import ColumnElement, and_, or_, select, update
from sqlalchemy.orm import Session, sessionmaker

from english_for_developers.email_settings import EmailSettings
from english_for_developers.mail import transport
from english_for_developers.mail.outbox import decrypt_secret
from english_for_developers.mail.templates import render
from english_for_developers.storage.email_models import EmailOutbox

LEASE = timedelta(minutes=2)
MAX_ATTEMPTS = 6
BACKOFF = tuple(timedelta(seconds=seconds) for seconds in (10, 30, 60, 120, 240))
IDLE_SECONDS = 1.0
HEARTBEAT = Path(tempfile.gettempdir()) / "mailer.heartbeat"
DISABLED_SECONDS = 60.0
ERROR_SECONDS = 5.0
logger = logging.getLogger("english_for_developers.mail")

Clock = Callable[[], datetime]
Send = Callable[[EmailSettings, str, str, str, str], None]


@dataclass(frozen=True, slots=True)
class Letter:
    id: UUID
    kind: str
    to_email: str
    payload: bytes | None
    attempts: int
    lease: datetime


def _now() -> datetime:
    return datetime.now(UTC)


def _abandoned(now: datetime) -> ColumnElement[bool]:
    return and_(EmailOutbox.status == "sending", EmailOutbox.locked_until <= now)


def expire(factory: sessionmaker[Session], now: datetime) -> None:
    """Cancel outdated letters and erase their secrets, skipping rows in use."""
    with factory() as session, session.begin():
        outdated = session.scalars(
            select(EmailOutbox.id)
            .where(
                or_(EmailOutbox.status == "queued", _abandoned(now)),
                EmailOutbox.expires_at <= now,
            )
            .with_for_update(skip_locked=True)
        ).all()
        if not outdated:
            return
        session.execute(
            update(EmailOutbox)
            .where(EmailOutbox.id.in_(outdated))
            .values(status="cancelled", payload=None, locked_until=None)
        )
    for letter_id in outdated:
        logger.info("mail.expired id=%s", letter_id)


def claim(factory: sessionmaker[Session], now: datetime) -> Letter | None:
    """Take one due letter; give up on the ones that keep crashing the sender."""
    expire(factory, now)
    with factory() as session, session.begin():
        row = session.scalar(
            select(EmailOutbox)
            .where(
                or_(
                    and_(EmailOutbox.status == "queued", EmailOutbox.next_attempt_at <= now),
                    _abandoned(now),
                ),
                EmailOutbox.expires_at > now,
            )
            .order_by(EmailOutbox.next_attempt_at)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
        if row is None:
            return None
        if row.attempts >= MAX_ATTEMPTS:
            row.status, row.payload, row.locked_until = "dead", None, None
            logger.error("mail.dead id=%s kind=%s error=lease_expired", row.id, row.kind)
            return None
        row.status = "sending"
        row.attempts += 1
        row.locked_until = now + LEASE
        return Letter(row.id, row.kind, row.to_email, row.payload, row.attempts, row.locked_until)


def _finish(factory: sessionmaker[Session], letter: Letter, **values: object) -> None:
    """Record the outcome only while this claim still owns the letter."""
    with factory() as session, session.begin():
        session.execute(
            update(EmailOutbox)
            .where(
                EmailOutbox.id == letter.id,
                EmailOutbox.status == "sending",
                EmailOutbox.locked_until == letter.lease,
            )
            .values(locked_until=None, **values)
        )


def _smtp_code(error: Exception) -> object:
    """The numeric reply only; refused recipients keep it next to the address."""
    if isinstance(error, smtplib.SMTPRecipientsRefused):
        return next((code for code, _text in error.recipients.values()), "-")
    return getattr(error, "smtp_code", "-")


def process_one(
    factory: sessionmaker[Session],
    settings: EmailSettings,
    *,
    clock: Clock = _now,
    send: Send = transport.send,
) -> bool:
    """Send at most one letter; False when nothing was due."""
    letter = claim(factory, clock())
    if letter is None:
        return False
    try:
        secret = None if letter.payload is None else decrypt_secret(settings, letter.payload)
        subject, body = render(letter.kind, secret, public_base_url=settings.public_base_url)
        send(settings, letter.to_email, subject, body, str(letter.id))
    except Exception as error:
        # The class and SMTP code only: SMTP error texts repeat the address.
        details = (
            f"id={letter.id} kind={letter.kind} error={type(error).__name__} "
            f"code={_smtp_code(error)}"
        )
        if letter.attempts >= MAX_ATTEMPTS:
            _finish(factory, letter, status="dead", payload=None)
            logger.error("mail.dead %s", details)
        else:
            retry_at = clock() + BACKOFF[letter.attempts - 1]
            _finish(factory, letter, status="queued", next_attempt_at=retry_at)
            logger.warning("mail.retry %s", details)
    else:
        _finish(factory, letter, status="sent", payload=None, sent_at=clock())
        logger.info("mail.sent id=%s kind=%s", letter.id, letter.kind)
    return True


def run(
    factory: sessionmaker[Session],
    settings: EmailSettings,
    stop: Event,
    *,
    heartbeat: Path = HEARTBEAT,
) -> None:
    """Send until asked to stop; without mail settings only expire old secrets."""
    if not settings.smtp_host:
        logger.warning("mail.disabled SMTP is not configured; nothing will be sent")
    while not stop.is_set():
        try:
            if not settings.smtp_host:
                expire(factory, _now())
                pause = DISABLED_SECONDS
            else:
                pause = 0.0 if process_one(factory, settings) else IDLE_SECONDS
            # After the database answered: stale when it fails or the loop hangs.
            heartbeat.touch()
            stop.wait(pause)
        except Exception as error:
            logger.error("mail.worker_error error=%s", type(error).__name__)
            stop.wait(ERROR_SECONDS)
