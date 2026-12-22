"""Lifetime of an unconfirmed registration, shared by the routes and the context."""

from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from english_for_developers.api.schemas import PendingRegistrationState
from english_for_developers.storage.email_models import PendingRegistration

CODE_TTL = timedelta(minutes=15)
RESEND_COOLDOWN = timedelta(seconds=60)
MAX_CODE_ATTEMPTS = 5


def pending_state(
    db: Session, guest_session_id: UUID, now: datetime
) -> PendingRegistrationState | None:
    row = db.scalar(
        select(PendingRegistration).where(
            PendingRegistration.guest_session_id == guest_session_id,
            PendingRegistration.expires_at > now,
            PendingRegistration.attempts < MAX_CODE_ATTEMPTS,
        )
    )
    if row is None:
        return None
    return PendingRegistrationState(
        expires_at=row.expires_at, resend_at=row.last_sent_at + RESEND_COOLDOWN
    )
