"""Queue a letter in the caller's transaction, within the daily capacity."""

from datetime import datetime, timedelta
from uuid import UUID, uuid4

from cryptography.fernet import Fernet
from sqlalchemy import update
from sqlalchemy.orm import Session

from english_for_developers.accounts.throttle import consume
from english_for_developers.email_settings import EmailSettings
from english_for_developers.storage.email_models import EmailOutbox

# Sign-up letters cannot use the last fifth of the day: password reset must work.
RESERVED_KINDS = frozenset({"reset_link", "password_changed"})
UNRESERVED_PERCENT = 80


def encrypt_secret(settings: EmailSettings, secret: str) -> bytes:
    return Fernet(settings.outbox_key).encrypt(secret.encode())


def decrypt_secret(settings: EmailSettings, payload: bytes) -> str:
    return Fernet(settings.outbox_key).decrypt(payload).decode()


def reserve(session: Session, settings: EmailSettings, kind: str, now: datetime) -> bool:
    """Take one letter of today's capacity; also used where no letter may be sent.

    Two separate counters: sign-up cannot use the reset share, and cannot learn
    from its own refusals whether a reset letter went to some address.
    """
    signup = settings.daily_cap * UNRESERVED_PERCENT // 100
    pool, limit = (
        ("reset", settings.daily_cap - signup) if kind in RESERVED_KINDS else ("signup", signup)
    )
    window = timedelta(days=1)
    return consume(session, "mail_day", pool, limit=limit, window=window, now=now) is None


def enqueue(
    session: Session,
    settings: EmailSettings,
    *,
    kind: str,
    to_email: str,
    secret: str | None,
    ref_id: UUID | None,
    expires_at: datetime,
    now: datetime,
) -> bool:
    """Reserve one letter of today's capacity and queue it; False when none is left.

    Both happen in the caller's transaction, so a rollback releases the capacity.
    The counter row stays locked until commit: call this last.
    """
    if not reserve(session, settings, kind, now):
        return False
    session.add(
        EmailOutbox(
            id=uuid4(),
            kind=kind,
            to_email=to_email,
            payload=None if secret is None else encrypt_secret(settings, secret),
            ref_id=ref_id,
            status="queued",
            next_attempt_at=now,
            expires_at=expires_at,
            created_at=now,
        )
    )
    session.flush()
    return True


def cancel(session: Session, ref_id: UUID) -> None:
    """Drop the unsent letters of a replaced code or link and erase their secrets.

    A letter already handed to the server cannot be recalled.
    """
    session.execute(
        update(EmailOutbox)
        .where(EmailOutbox.ref_id == ref_id, EmailOutbox.status.in_(("queued", "sending")))
        .values(status="cancelled", payload=None, locked_until=None)
    )
