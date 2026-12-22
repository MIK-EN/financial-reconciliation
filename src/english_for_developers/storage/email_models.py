"""Tables behind email registration, password reset, the mail queue and auth limits."""

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    String,
    Text,
    UniqueConstraint,
    false,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from english_for_developers.storage.models import Base

TIMESTAMP = DateTime(timezone=True)


class _CodeConfirmation:
    """Columns shared by the two kinds of not yet confirmed addresses."""

    id: Mapped[UUID] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(Text)
    code_hmac: Mapped[str] = mapped_column(String(64))
    attempts: Mapped[int] = mapped_column(server_default=text("0"))
    inert: Mapped[bool] = mapped_column(server_default=false())
    created_at: Mapped[datetime] = mapped_column(TIMESTAMP)
    expires_at: Mapped[datetime] = mapped_column(TIMESTAMP)
    last_sent_at: Mapped[datetime] = mapped_column(TIMESTAMP)


def _confirmation_checks() -> tuple[CheckConstraint, ...]:
    return (
        CheckConstraint("length(code_hmac) = 64", name="code_hmac_length"),
        CheckConstraint("attempts >= 0", name="attempts_nonnegative"),
    )


class PendingRegistration(_CodeConfirmation, Base):
    __tablename__ = "pending_registrations"
    __table_args__ = (UniqueConstraint("guest_session_id"), *_confirmation_checks())

    guest_session_id: Mapped[UUID] = mapped_column(
        ForeignKey("browser_sessions.id", ondelete="CASCADE")
    )
    password_hash: Mapped[str] = mapped_column(String(255))
    run_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("onboarding_runs.id", ondelete="SET NULL")
    )


class PendingEmail(_CodeConfirmation, Base):
    __tablename__ = "pending_emails"
    __table_args__ = (UniqueConstraint("user_id"), *_confirmation_checks())

    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    session_id: Mapped[UUID] = mapped_column(ForeignKey("browser_sessions.id", ondelete="CASCADE"))


class PasswordReset(Base):
    __tablename__ = "password_resets"
    __table_args__ = (
        UniqueConstraint("token_hash"),
        CheckConstraint("length(token_hash) = 64", name="token_hash_sha256_length"),
        Index(
            "uq_password_resets_one_active",
            "user_id",
            unique=True,
            postgresql_where=text("used_at IS NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    token_hash: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(TIMESTAMP)
    expires_at: Mapped[datetime] = mapped_column(TIMESTAMP)
    used_at: Mapped[datetime | None] = mapped_column(TIMESTAMP)


class EmailOutbox(Base):
    __tablename__ = "email_outbox"
    __table_args__ = (
        Index("ix_email_outbox_status_next_attempt", "status", "next_attempt_at"),
        CheckConstraint(
            "kind IN ('register_code', 'reset_link', 'password_changed', 'add_email_code')",
            name="kind_valid",
        ),
        CheckConstraint(
            "status IN ('queued', 'sending', 'sent', 'dead', 'cancelled')", name="status_valid"
        ),
        CheckConstraint("attempts >= 0", name="attempts_nonnegative"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True)
    kind: Mapped[str] = mapped_column(String(32))
    to_email: Mapped[str] = mapped_column(Text)
    payload: Mapped[bytes | None]
    ref_id: Mapped[UUID | None]
    status: Mapped[str] = mapped_column(String(16))
    attempts: Mapped[int] = mapped_column(server_default=text("0"))
    next_attempt_at: Mapped[datetime] = mapped_column(TIMESTAMP)
    locked_until: Mapped[datetime | None] = mapped_column(TIMESTAMP)
    expires_at: Mapped[datetime] = mapped_column(TIMESTAMP)
    created_at: Mapped[datetime] = mapped_column(TIMESTAMP)
    sent_at: Mapped[datetime | None] = mapped_column(TIMESTAMP)


class AuthThrottle(Base):
    __tablename__ = "auth_throttle"
    __table_args__ = (
        CheckConstraint(
            "scope IN ('mail_to', 'reset_to', 'mail_ip', 'mail_day', 'login_id')",
            name="scope_valid",
        ),
        CheckConstraint("count >= 0", name="count_nonnegative"),
    )

    scope: Mapped[str] = mapped_column(String(16), primary_key=True)
    key_hmac: Mapped[str] = mapped_column(String(64), primary_key=True)
    window_start: Mapped[datetime] = mapped_column(TIMESTAMP)
    count: Mapped[int]
    blocked_until: Mapped[datetime | None] = mapped_column(TIMESTAMP)


class SecurityEvent(Base):
    __tablename__ = "security_events"

    id: Mapped[UUID] = mapped_column(primary_key=True)
    user_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    kind: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(TIMESTAMP)
    meta: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
