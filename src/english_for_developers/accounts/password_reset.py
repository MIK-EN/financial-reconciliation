"""Password reset by a one-time link, without revealing which addresses exist."""

import secrets
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from english_for_developers.accounts.email_address import normalize_email
from english_for_developers.accounts.keyed_hash import keyed_hash
from english_for_developers.accounts.login_limits import SCOPE as LOGIN_SCOPE
from english_for_developers.accounts.login_limits import login_key
from english_for_developers.accounts.mail_limits import (
    MAIL_IP_LIMIT,
    MAIL_IP_WINDOW,
    MAIL_TO_LIMIT,
    client_key,
    too_many,
)
from english_for_developers.accounts.passwords import hash_password
from english_for_developers.accounts.security_events import add_event, name_hash
from english_for_developers.accounts.throttle import consume, reset
from english_for_developers.api.errors import ApiError
from english_for_developers.email_settings import EmailSettings
from english_for_developers.mail.outbox import cancel, encrypt_secret, enqueue
from english_for_developers.storage.email_models import PasswordReset
from english_for_developers.storage.models import BrowserSession, User

LINK_TTL = timedelta(minutes=30)
FRESH_LINK = timedelta(minutes=10)
# No longer than a link outlives its fresh period: when strangers use up the
# requests, the owner still holds a working link until the window ends.
REQUEST_WINDOW = LINK_TTL - FRESH_LINK
NOTICE_TTL = timedelta(hours=24)
LOCK_ATTEMPTS = 3
LOCK_NOT_AVAILABLE = "55P03"


def _token_hash(token: str) -> str:
    return sha256(token.encode()).hexdigest()


def _invalid() -> ApiError:
    return ApiError(400, "invalid_token", "The link is invalid or has expired")


def _count_request(
    db: Session, settings: EmailSettings, email: str, client_host: str, now: datetime
) -> None:
    """`reset_to` is separate from `mail_to`: strangers cannot switch the reset off."""
    for scope, value, limit, window in (
        ("reset_to", email, MAIL_TO_LIMIT, REQUEST_WINDOW),
        ("mail_ip", client_key(client_host), MAIL_IP_LIMIT, MAIL_IP_WINDOW),
    ):
        key = keyed_hash(settings.auth_pepper, scope, value)
        left = consume(db, scope, key, limit=limit, window=window, now=now)
        if left is not None:
            raise too_many(left)


def forgot(db: Session, settings: EmailSettings, *, email: str, client_host: str) -> None:
    """Queue a link for a confirmed address; the caller answers the same either way."""
    try:
        email = normalize_email(email)
    except ValueError:
        raise ApiError(422, "invalid_email", "This email address is not supported") from None
    token = secrets.token_urlsafe(32)
    with db.begin():
        _count_request(db, settings, email, client_host, datetime.now(UTC))
        # Parallel requests for one address already queue on its `reset_to` row.
        # The user lock keeps the reset's order, users then password_resets.
        user = db.scalar(select(User).where(User.email == email).with_for_update())
        now = datetime.now(UTC)
        meta = name_hash(settings.auth_pepper, email)
        add_event(db, "auth.reset.requested", None if user is None else user.id, meta)
        if user is None:
            encrypt_secret(settings, token)  # The same work as for a real address.
            return
        active = db.scalar(
            select(PasswordReset)
            .where(PasswordReset.user_id == user.id, PasswordReset.used_at.is_(None))
            .with_for_update()
        )
        # A repeated request must not keep killing the link the owner is opening.
        if active is not None and active.expires_at > now and active.created_at > now - FRESH_LINK:
            encrypt_secret(settings, token)
            return
        # A savepoint: with no capacity the old link survives, while the request
        # stays counted exactly like one for an unknown address.
        replacement = db.begin_nested()
        if active is not None:
            active.used_at = now
            cancel(db, active.id)
            db.flush()
        fresh = PasswordReset(
            id=uuid4(),
            user_id=user.id,
            token_hash=_token_hash(token),
            created_at=now,
            expires_at=now + LINK_TTL,
        )
        db.add(fresh)
        db.flush()
        if not enqueue(
            db,
            settings,
            kind="reset_link",
            to_email=email,
            secret=token,
            ref_id=fresh.id,
            expires_at=fresh.expires_at,
            now=now,
        ):
            replacement.rollback()


def reset_password(db: Session, settings: EmailSettings, *, token: str, password: str) -> None:
    """Spend the link: new password, every session ended, the owner told by letter."""
    token_hash = _token_hash(token)
    with db.begin():
        # Checked before Argon2, so junk tokens cannot occupy the hashing slots.
        user_id = db.scalar(
            select(PasswordReset.user_id).where(
                PasswordReset.token_hash == token_hash,
                PasswordReset.used_at.is_(None),
                PasswordReset.expires_at > datetime.now(UTC),
            )
        )
    if user_id is None:
        raise _invalid()
    password_hash = hash_password(password)
    for _ in range(LOCK_ATTEMPTS):
        if _apply(db, settings, user_id, token_hash, password_hash):
            return
    raise ApiError(503, "busy", "The service is busy, try again")


def _apply(
    db: Session, settings: EmailSettings, user_id: UUID, token_hash: str, password_hash: str
) -> bool:
    """One attempt; False when a new session is busy with another request.

    Lock order as in sign-in: browser sessions by id, then the user. Sessions
    that appeared meanwhile are locked without waiting, so this cannot deadlock
    and parallel sign-ins cannot exhaust the attempts.
    """
    live = (
        select(BrowserSession)
        .where(BrowserSession.user_id == user_id, BrowserSession.revoked_at.is_(None))
        .order_by(BrowserSession.id)
        .execution_options(populate_existing=True)
    )
    with db.begin():
        db.scalars(live.with_for_update()).all()
        user = db.scalar(
            select(User)
            .where(User.id == user_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        # The user lock stops new sessions, so this list is complete.
        try:
            sessions = db.scalars(live.with_for_update(nowait=True)).all()
        except OperationalError as error:
            if getattr(error.orig, "sqlstate", None) != LOCK_NOT_AVAILABLE:
                raise
            db.rollback()
            return False
        link = db.scalar(
            select(PasswordReset)
            .where(PasswordReset.token_hash == token_hash)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        now = datetime.now(UTC)
        if (
            user is None
            or user.email is None
            or link is None
            or link.used_at is not None
            or link.expires_at <= now
        ):
            raise _invalid()
        add_event(db, "auth.reset.completed", user.id)
        link.used_at = now
        user.password_hash = password_hash
        for row in sessions:
            row.revoked_at = now
        cancel(db, link.id)
        if settings.auth_pepper:
            reset(db, LOGIN_SCOPE, login_key(settings.auth_pepper, user.id, ""))
        db.flush()
        # With no capacity left the password still changes; only the notice is lost.
        if settings.outbox_key:
            enqueue(
                db,
                settings,
                kind="password_changed",
                to_email=user.email,
                secret=None,
                ref_id=link.id,
                expires_at=now + NOTICE_TTL,
                now=now,
            )
    return True
