"""Sign-up by email: the account exists only after the code from the letter.

A taken address gets an inert pending row: the same work, limits and answers,
but no letter and no code that can ever match.
"""

import secrets
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from english_for_developers.accounts.activity import record_event
from english_for_developers.accounts.claim import attach_completed_run
from english_for_developers.accounts.email_address import normalize_email
from english_for_developers.accounts.keyed_hash import keyed_hash
from english_for_developers.accounts.mail_limits import count_letter, too_many
from english_for_developers.accounts.passwords import hash_password
from english_for_developers.accounts.pending import (
    CODE_TTL,
    MAX_CODE_ATTEMPTS,
    RESEND_COOLDOWN,
)
from english_for_developers.accounts.security_events import add_event, name_hash, record_failure
from english_for_developers.accounts.sessions import (
    hash_session_token,
    issue_csrf_secret,
    issue_session_token,
    require_csrf_token,
)
from english_for_developers.api.errors import ApiError
from english_for_developers.api.schemas import AccountContext
from english_for_developers.email_settings import EmailSettings
from english_for_developers.mail.outbox import cancel, encrypt_secret, enqueue, reserve
from english_for_developers.storage.email_models import PendingRegistration
from english_for_developers.storage.models import BrowserSession, OnboardingRun, User

KIND = "register_code"


class _AddressTaken(Exception):
    pass


def _expired() -> ApiError:
    return ApiError(410, "code_expired", "The code has expired, start again")


def _invalid() -> ApiError:
    return ApiError(400, "invalid_code", "The code is wrong")


def _guest(
    db: Session,
    guest_token: str | None,
    auth_token: str | None,
    csrf_token: str | None,
    *,
    lock: bool,
) -> BrowserSession:
    """The browser's live guest session with a valid CSRF token and nobody signed in."""
    guest_hash, auth_hash = (
        hash_session_token(token) if token and token.isascii() else None
        for token in (guest_token, auth_token)
    )
    statement = (
        select(BrowserSession)
        .where(BrowserSession.token_hash.in_([guest_hash, auth_hash]))
        .order_by(BrowserSession.id)
        .execution_options(populate_existing=True)
    )
    sessions = db.scalars(statement.with_for_update() if lock else statement).all()
    now = datetime.now(UTC)  # The lock may have been waited for.
    live = [s for s in sessions if s.revoked_at is None and s.expires_at > now]
    if any(s.token_hash == auth_hash and s.kind == "authenticated" for s in live):
        raise ApiError(409, "already_authenticated", "Already authenticated")
    guest = next((s for s in live if s.token_hash == guest_hash and s.kind == "anonymous"), None)
    if guest is None:
        raise ApiError(403, "session_unavailable", "Anonymous session is unavailable")
    try:
        require_csrf_token(csrf_token, guest.csrf_secret)
    except (ValueError, TypeError) as exc:
        raise ApiError(403, "csrf_not_allowed", "CSRF token is invalid") from exc
    return guest


def _pending(db: Session, guest_id: UUID) -> PendingRegistration | None:
    return db.scalar(
        select(PendingRegistration)
        .where(PendingRegistration.guest_session_id == guest_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def _is_taken(db: Session, email: str) -> bool:
    return db.scalar(select(User.id).where(User.email == email)) is not None


def _require_cooldown(pending: PendingRegistration, now: datetime) -> None:
    left = pending.last_sent_at + RESEND_COOLDOWN - now
    if left > timedelta(0):
        raise too_many(left)


def _code_hmac(settings: EmailSettings, pending_id: UUID, code: str) -> str:
    return keyed_hash(settings.auth_pepper, KIND, f"{pending_id}:{code}")


def _issue_code(
    db: Session, settings: EmailSettings, pending: PendingRegistration, now: datetime
) -> None:
    """Give `pending` a fresh code and queue it, unless the address is taken."""
    code = f"{secrets.randbelow(1_000_000):06d}"
    pending.code_hmac = _code_hmac(settings, pending.id, code)
    pending.attempts = 0
    pending.expires_at = now + CODE_TTL
    pending.last_sent_at = now
    db.flush()
    if pending.inert:
        encrypt_secret(settings, code)
        queued = reserve(db, settings, KIND, now)
    else:
        queued = enqueue(
            db,
            settings,
            kind=KIND,
            to_email=pending.email,
            secret=code,
            ref_id=pending.id,
            expires_at=pending.expires_at,
            now=now,
        )
    if not queued:
        raise ApiError(503, "mail_unavailable", "Letters cannot be sent now, try later")


def start(
    db: Session,
    settings: EmailSettings,
    *,
    email: str,
    password: str,
    run_id: UUID | None,
    guest_token: str | None,
    auth_token: str | None,
    csrf_token: str | None,
    client_host: str,
) -> None:
    try:
        email = normalize_email(email)
    except ValueError:
        raise ApiError(422, "invalid_email", "This email address is not supported") from None
    with db.begin():
        _guest(db, guest_token, auth_token, csrf_token, lock=False)
    password_hash = hash_password(password)  # Expensive work precedes all row locks.
    with db.begin():
        # The guest lock serializes parallel requests of one browser.
        guest = _guest(db, guest_token, auth_token, csrf_token, lock=True)
        previous = _pending(db, guest.id)
        now = datetime.now(UTC)
        if previous is not None and previous.email == email:
            _require_cooldown(previous, now)
        count_letter(db, settings, email=email, client_host=client_host, now=now)
        if previous is not None:
            cancel(db, previous.id)
            db.delete(previous)
            db.flush()
        pending = PendingRegistration(
            id=uuid4(),
            guest_session_id=guest.id,
            email=email,
            password_hash=password_hash,
            run_id=db.scalar(
                select(OnboardingRun.id).where(
                    OnboardingRun.id == run_id, OnboardingRun.anonymous_session_id == guest.id
                )
            ),
            inert=_is_taken(db, email),
            created_at=now,
        )
        db.add(pending)
        add_event(db, "auth.register.started", meta=name_hash(settings.auth_pepper, email))
        _issue_code(db, settings, pending, now)


def resend(
    db: Session,
    settings: EmailSettings,
    *,
    guest_token: str | None,
    auth_token: str | None,
    csrf_token: str | None,
    client_host: str,
) -> None:
    with db.begin():
        guest = _guest(db, guest_token, auth_token, csrf_token, lock=True)
        pending = _pending(db, guest.id)
        now = datetime.now(UTC)
        if pending is None or pending.expires_at <= now or pending.attempts >= MAX_CODE_ATTEMPTS:
            raise _expired()
        _require_cooldown(pending, now)
        count_letter(db, settings, email=pending.email, client_host=client_host, now=now)
        cancel(db, pending.id)
        # Confirmed elsewhere meanwhile: stop sending letters that cannot work.
        pending.inert = pending.inert or _is_taken(db, pending.email)
        _issue_code(db, settings, pending, now)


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
        guest = _guest(db, guest_token, auth_token, csrf_token, lock=False)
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
        raise _expired()
    matches = secrets.compare_digest(_code_hmac(settings, claimed.id, code), claimed.code_hmac)
    if claimed.inert or not matches:
        record_failure(db, "auth.register.failed")
        raise _expired() if claimed.attempts >= MAX_CODE_ATTEMPTS else _invalid()

    token = issue_session_token()
    try:
        return _create_account(
            db, claimed.id, claimed.code_hmac, token, guest_token, auth_token, csrf_token, ttl_days
        )
    except _AddressTaken:  # Another browser confirmed this address first.
        record_failure(db, "auth.register.failed")
        raise _invalid() from None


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
        guest = _guest(db, guest_token, auth_token, csrf_token, lock=True)
        pending = _pending(db, guest.id)
        now = datetime.now(UTC)
        # A resend or a new start may have replaced the code meanwhile.
        if pending is None or pending.id != claimed_id or pending.code_hmac != claimed_hmac:
            raise _expired()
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
            csrf_token=auth.csrf_secret,
            current_run_id=pending.run_id if attached else None,
            expires_at=auth.expires_at,
        )
    return context, token
