"""A signed-in account without an email adds one and proves it with a code.

A taken address gets an inert pending row, like sign-up: same answers, no letter.
"""

import secrets
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from english_for_developers.accounts.email_address import normalize_email
from english_for_developers.accounts.keyed_hash import keyed_hash
from english_for_developers.accounts.mail_limits import count_letter, too_many
from english_for_developers.accounts.pending import CODE_TTL, MAX_CODE_ATTEMPTS, RESEND_COOLDOWN
from english_for_developers.accounts.security_events import add_event, record_failure
from english_for_developers.accounts.sessions import hash_session_token, require_csrf_token
from english_for_developers.api.errors import ApiError
from english_for_developers.email_settings import EmailSettings
from english_for_developers.mail.outbox import cancel, encrypt_secret, enqueue, reserve
from english_for_developers.storage.email_models import PendingEmail
from english_for_developers.storage.models import BrowserSession, User

KIND = "add_email_code"


def _expired() -> ApiError:
    return ApiError(410, "code_expired", "The code has expired, start again")


def _account(
    db: Session, auth_token: str | None, csrf_token: str | None
) -> tuple[BrowserSession, User]:
    """Lock the live session and its user; only an account without an email passes."""
    token_hash = hash_session_token(auth_token) if auth_token and auth_token.isascii() else None
    auth = db.scalar(
        select(BrowserSession)
        .where(BrowserSession.token_hash == token_hash, BrowserSession.kind == "authenticated")
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if auth is None or auth.revoked_at is not None or auth.expires_at <= datetime.now(UTC):
        raise ApiError(401, "authentication_required", "Authentication is required")
    try:
        require_csrf_token(csrf_token, auth.csrf_secret)
    except (ValueError, TypeError) as exc:
        raise ApiError(403, "csrf_not_allowed", "CSRF token is invalid") from exc
    user = db.scalars(
        select(User)
        .where(User.id == auth.user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).one()
    if user.email is not None:
        raise ApiError(409, "email_already_set", "The account already has an email")
    return auth, user


def _code_hmac(settings: EmailSettings, pending_id: UUID, code: str) -> str:
    return keyed_hash(settings.auth_pepper, KIND, f"{pending_id}:{code}")


def _pending(db: Session, user_id: UUID) -> PendingEmail | None:
    return db.scalar(
        select(PendingEmail)
        .where(PendingEmail.user_id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def start(
    db: Session,
    settings: EmailSettings,
    *,
    email: str,
    auth_token: str | None,
    csrf_token: str | None,
    client_host: str,
) -> None:
    try:
        email = normalize_email(email)
    except ValueError:
        raise ApiError(422, "invalid_email", "This email address is not supported") from None
    with db.begin():
        auth, user = _account(db, auth_token, csrf_token)
        previous = _pending(db, user.id)
        now = datetime.now(UTC)
        if previous is not None and previous.email == email:
            left = previous.last_sent_at + RESEND_COOLDOWN - now
            if left > timedelta(0):
                raise too_many(left)
        count_letter(db, settings, email=email, client_host=client_host, now=now)
        if previous is not None:
            cancel(db, previous.id)
            db.delete(previous)
            db.flush()
        pending_id, code = uuid4(), f"{secrets.randbelow(1_000_000):06d}"
        inert = db.scalar(select(User.id).where(User.email == email)) is not None
        db.add(
            PendingEmail(
                id=pending_id,
                user_id=user.id,
                session_id=auth.id,
                email=email,
                code_hmac=_code_hmac(settings, pending_id, code),
                inert=inert,
                created_at=now,
                expires_at=now + CODE_TTL,
                last_sent_at=now,
            )
        )
        add_event(db, "auth.email.started", user.id)
        db.flush()
        if inert:
            encrypt_secret(settings, code)
            queued = reserve(db, settings, KIND, now)
        else:
            queued = enqueue(
                db,
                settings,
                kind=KIND,
                to_email=email,
                secret=code,
                ref_id=pending_id,
                expires_at=now + CODE_TTL,
                now=now,
            )
        if not queued:
            raise ApiError(503, "mail_unavailable", "Letters cannot be sent now, try later")


def confirm(
    db: Session,
    settings: EmailSettings,
    *,
    code: str,
    auth_token: str | None,
    csrf_token: str | None,
) -> str:
    """Attach the address to the account and return it."""
    with db.begin():
        auth, user = _account(db, auth_token, csrf_token)
        user_id, session_id = user.id, auth.id
        # Committed before the comparison, so guesses cannot exceed the limit.
        claimed = db.execute(
            update(PendingEmail)
            .where(
                PendingEmail.user_id == user_id,
                PendingEmail.session_id == session_id,
                PendingEmail.attempts < MAX_CODE_ATTEMPTS,
                PendingEmail.expires_at > datetime.now(UTC),
            )
            .values(attempts=PendingEmail.attempts + 1)
            .returning(
                PendingEmail.id,
                PendingEmail.code_hmac,
                PendingEmail.attempts,
                PendingEmail.inert,
            )
        ).one_or_none()
    if claimed is None or not settings.auth_pepper:
        raise _expired()
    matches = secrets.compare_digest(_code_hmac(settings, claimed.id, code), claimed.code_hmac)
    if claimed.inert or not matches:
        record_failure(db, "auth.email.failed", user_id)
        if claimed.attempts >= MAX_CODE_ATTEMPTS:
            raise _expired()
        raise ApiError(400, "invalid_code", "The code is wrong")
    try:
        with db.begin():
            _auth, user = _account(db, auth_token, csrf_token)
            pending = _pending(db, user.id)
            if (
                pending is None
                or pending.id != claimed.id
                or pending.code_hmac != claimed.code_hmac
            ):
                raise _expired()
            email = pending.email
            user.email, user.email_verified_at = email, datetime.now(UTC)
            cancel(db, pending.id)
            db.delete(pending)
            add_event(db, "auth.email.confirmed", user.id)
    except IntegrityError as error:
        # Another account confirmed this address first.
        if getattr(getattr(error.orig, "diag", None), "constraint_name", None) != "uq_users_email":
            raise
        record_failure(db, "auth.email.failed", user_id)
        raise ApiError(400, "invalid_code", "The code is wrong") from None
    return email
