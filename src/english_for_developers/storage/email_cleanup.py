"""Retention for the email auth tables; keeps addresses and secrets short-lived."""

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, cast

from sqlalchemy import CursorResult, Delete, Update, delete, or_, update
from sqlalchemy.orm import Session

from english_for_developers.storage.email_models import (
    AuthThrottle,
    EmailOutbox,
    PasswordReset,
    PendingEmail,
    PendingRegistration,
    SecurityEvent,
)

LETTERS_KEPT = timedelta(days=7)
EVENTS_KEPT = timedelta(days=90)
# The longest window and the sign-in memory are both one day.
THROTTLE_KEPT = timedelta(days=1)


@dataclass(frozen=True, slots=True)
class EmailCleanup:
    pending: int = 0
    resets: int = 0
    throttle: int = 0
    letters: int = 0
    events: int = 0


def cleanup_email_rows(session: Session, now: datetime) -> EmailCleanup:
    """The caller owns the transaction."""
    # A stopped mailer cannot erase outdated secrets itself.
    _run(
        session,
        update(EmailOutbox)
        .where(EmailOutbox.status.in_(("queued", "sending")), EmailOutbox.expires_at <= now)
        .values(status="cancelled", payload=None, locked_until=None),
    )
    return EmailCleanup(
        pending=_run(
            session, delete(PendingRegistration).where(PendingRegistration.expires_at <= now)
        )
        + _run(session, delete(PendingEmail).where(PendingEmail.expires_at <= now)),
        resets=_run(session, delete(PasswordReset).where(PasswordReset.expires_at <= now)),
        throttle=_run(
            session,
            delete(AuthThrottle).where(
                AuthThrottle.window_start <= now - THROTTLE_KEPT,
                or_(AuthThrottle.blocked_until.is_(None), AuthThrottle.blocked_until <= now),
            ),
        ),
        letters=_run(
            session,
            delete(EmailOutbox).where(
                EmailOutbox.status.in_(("sent", "dead", "cancelled")),
                EmailOutbox.created_at <= now - LETTERS_KEPT,
            ),
        ),
        events=_run(
            session, delete(SecurityEvent).where(SecurityEvent.created_at <= now - EVENTS_KEPT)
        ),
    )


def _run(session: Session, statement: Delete | Update) -> int:
    statement = statement.execution_options(synchronize_session=False)
    return cast(CursorResult[Any], session.execute(statement)).rowcount
