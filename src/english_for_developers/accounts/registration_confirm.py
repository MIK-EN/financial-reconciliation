"""The second step of sign-up: the code turns a pending row into an account."""

import secrets
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from english_for_developers.accounts.activity import record_event
from english_for_developers.accounts.claim import attach_completed_run
from english_for_developers.accounts.pending import MAX_CODE_ATTEMPTS
from english_for_developers.accounts.registration import (
    code_hmac,
    expired,
    guest_session,
    invalid,
    pending_row,
)
from english_for_developers.accounts.security_events import add_event, record_failure
from english_for_developers.accounts.sessions import (
    hash_session_token,
    issue_csrf_secret,
    issue_session_token,
)
from english_for_developers.api.schemas import AccountContext
from english_for_developers.email_settings import EmailSettings
from english_for_developers.mail.outbox import cancel
from english_for_developers.storage.email_models import PendingRegistration
from english_for_developers.storage.models import BrowserSession, User


class _AddressTaken(Exception):
    pass


def confirm(
    db: Session,
    settings: EmailSettings,
    *,
    code: str,
    guest_token: str | None,
    auth_token: str | None,
    csrf_token: str | None,
    ttl_days: int,
) -> tuple[AccountContext, str]:
    # The attempt is committed before the comparison: parallel requests cannot
    # exceed the limit, and a failing answer cannot roll the counter back.
    with db.begin():
        guest = guest_session(db, guest_token, auth_token, csrf_token, lock=False)
        claimed = db.execute(
            update(PendingRegistration)
            .where(
                PendingRegistration.guest_session_id == guest.id,
                PendingRegistration.attempts < MAX_CODE_ATTEMPTS,
                PendingRegistration.expires_at > datetime.now(UTC),
            )
            .values(attempts=PendingRegistration.attempts + 1)
            .returning(
                PendingRegistration.id,
                PendingRegistration.code_hmac,
                PendingRegistration.attempts,
                PendingRegistration.inert,
            )
        ).one_or_none()
    if claimed is None or not settings.auth_pepper:
        raise expired()
    matches = secrets.compare_digest(code_hmac(settings, claimed.id, code), claimed.code_hmac)
    if claimed.inert or not matches:
        record_failure(db, "auth.register.failed")
        raise expired() if claimed.attempts >= MAX_CODE_ATTEMPTS else invalid()

    token = issue_session_token()
    try:
        return _create_account(
            db, claimed.id, claimed.code_hmac, token, guest_token, auth_token, csrf_token, ttl_days
        )
    except _AddressTaken:  # Another browser confirmed this address first.
        record_failure(db, "auth.register.failed")
        raise invalid() from None


def _create_account(
    db: Session,
    claimed_id: UUID,
    claimed_hmac: str,
    token: str,
    guest_token: str | None,
    auth_token: str | None,
    csrf_token: str | None,
    ttl_days: int,
) -> tuple[AccountContext, str]:
    with db.begin():
        guest = guest_session(db, guest_token, auth_token, csrf_token, lock=True)
        pending = pending_row(db, guest.id)
        now = datetime.now(UTC)
        # A resend or a new start may have replaced the code meanwhile.
        if pending is None or pending.id != claimed_id or pending.code_hmac != claimed_hmac:
            raise expired()
        user_id = db.scalar(
            insert(User)
            .values(
                id=uuid4(),
                email=pending.email,
                email_verified_at=now,
                password_hash=pending.password_hash,
                created_at=now,
            )
            .on_conflict_do_nothing(index_elements=[User.email])
            .returning(User.id)
        )
        if user_id is None:
            raise _AddressTaken
        user = db.scalars(select(User).where(User.id == user_id).with_for_update()).one()
        attached = pending.run_id is not None and attach_completed_run(
            db, user, guest, pending.run_id, now
        )
        auth = BrowserSession(
            id=uuid4(),
            kind="authenticated",
            user_id=user.id,
            token_hash=hash_session_token(token),
            csrf_secret=issue_csrf_secret(),
            created_at=now,
            expires_at=now + timedelta(days=ttl_days),
        )
        db.add(auth)
        record_event(db, user.id, "login", auth.id, now)
        cancel(db, pending.id)
        db.delete(pending)
        add_event(db, "auth.register.confirmed", user.id)
        context = AccountContext(
            user_id=user.id,
            username=None,
            email=user.email,
            csrf_token=auth.csrf_secret,
            current_run_id=pending.run_id if attached else None,
            expires_at=auth.expires_at,
        )
    return context, token
