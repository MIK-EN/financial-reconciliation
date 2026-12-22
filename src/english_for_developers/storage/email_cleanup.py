"""Retention for the email auth tables; keeps addresses and secrets short-lived."""

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, cast

from sqlalchemy import (
    ColumnElement,
    CursorResult,
    Delete,
    Update,
    delete,
    inspect,
    or_,
    select,
    tuple_,
    update,
)
from sqlalchemy.orm import Session

from english_for_developers.storage.email_models import (
    AuthThrottle,
    EmailOutbox,
    PasswordReset,
    PendingEmail,
    PendingRegistration,
    SecurityEvent,
)
from english_for_developers.storage.models import Base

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


def _unlocked(model: type[Base], *conditions: ColumnElement[bool]) -> ColumnElement[bool]:
    """Rows nobody holds: cleanup never waits, so it cannot deadlock with requests."""
    columns = inspect(model).primary_key
    key = tuple_(*columns)
    free = select(*columns).where(*conditions)
    return key.in_(free.with_for_update(skip_locked=True))


def cleanup_email_rows(session: Session, now: datetime) -> EmailCleanup:
    """The caller owns the transaction."""
    # A stopped mailer cannot erase outdated secrets itself.
    _run(
        session,
        update(EmailOutbox)
        .where(
            _unlocked(
                EmailOutbox,
                EmailOutbox.status.in_(("queued", "sending")),
                EmailOutbox.expires_at <= now,
            )
        )
        .values(status="cancelled", payload=None, locked_until=None),
    )

    def purge(model: type[Base], *conditions: ColumnElement[bool]) -> int:
        return _run(session, delete(model).where(_unlocked(model, *conditions)))

    return EmailCleanup(
        pending=purge(PendingRegistration, PendingRegistration.expires_at <= now)
        + purge(PendingEmail, PendingEmail.expires_at <= now),
        resets=purge(PasswordReset, PasswordReset.expires_at <= now),
        throttle=purge(
            AuthThrottle,
            AuthThrottle.window_start <= now - THROTTLE_KEPT,
            or_(AuthThrottle.blocked_until.is_(None), AuthThrottle.blocked_until <= now),
        ),
        letters=purge(
            EmailOutbox,
            EmailOutbox.status.in_(("sent", "dead", "cancelled")),
            EmailOutbox.created_at <= now - LETTERS_KEPT,
        ),
        events=purge(SecurityEvent, SecurityEvent.created_at <= now - EVENTS_KEPT),
    )


def _run(session: Session, statement: Delete | Update) -> int:
    statement = statement.execution_options(synchronize_session=False)
    return cast(CursorResult[Any], session.execute(statement)).rowcount
