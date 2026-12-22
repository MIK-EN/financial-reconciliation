"""Add verified emails, pending confirmations, resets, the mail queue and auth limits.

Revision ID: 0009_email_auth
Revises: 0008_reader
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision: str = "0009_email_auth"
down_revision: str | Sequence[str] | None = "0008_reader"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _uuid(name: str, *, nullable: bool = False) -> sa.Column[str]:
    return sa.Column(name, UUID(as_uuid=True), nullable=nullable)


def _time(name: str, *, nullable: bool = False) -> sa.Column[str]:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable)


def _attempts() -> sa.Column[int]:
    return sa.Column("attempts", sa.Integer(), server_default=sa.text("0"), nullable=False)


def _reference(column: str, table: str, ondelete: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint([column], [f"{table}.id"], ondelete=ondelete)


def _create_confirmation_table(name: str, *extra: sa.schema.SchemaItem) -> None:
    op.create_table(
        name,
        _uuid("id"),
        sa.Column("email", sa.Text(), nullable=False),
        sa.Column("code_hmac", sa.String(64), nullable=False),
        _attempts(),
        sa.Column("inert", sa.Boolean(), server_default=sa.false(), nullable=False),
        _time("created_at"),
        _time("expires_at"),
        _time("last_sent_at"),
        *extra,
        sa.CheckConstraint("length(code_hmac) = 64", name="code_hmac_length"),
        sa.CheckConstraint("attempts >= 0", name="attempts_nonnegative"),
        sa.PrimaryKeyConstraint("id"),
    )


def upgrade() -> None:
    op.add_column("users", sa.Column("email", sa.Text()))
    op.add_column("users", _time("email_verified_at", nullable=True))
    op.create_unique_constraint("uq_users_email", "users", ["email"])
    op.create_check_constraint(
        "email_pair", "users", "(email IS NULL) = (email_verified_at IS NULL)"
    )
    op.create_check_constraint(
        "username_has_password", "users", "username IS NULL OR password_hash IS NOT NULL"
    )
    op.create_check_constraint(
        "password_has_identifier",
        "users",
        "password_hash IS NULL OR username IS NOT NULL OR email IS NOT NULL",
    )
    op.drop_constraint("credentials_pair", "users", type_="check")

    _create_confirmation_table(
        "pending_registrations",
        _uuid("guest_session_id"),
        sa.Column("password_hash", sa.String(255), nullable=False),
        _uuid("run_id", nullable=True),
        _reference("guest_session_id", "browser_sessions", "CASCADE"),
        _reference("run_id", "onboarding_runs", "SET NULL"),
        sa.UniqueConstraint("guest_session_id"),
    )
    _create_confirmation_table(
        "pending_emails",
        _uuid("user_id"),
        _uuid("session_id"),
        _reference("user_id", "users", "CASCADE"),
        _reference("session_id", "browser_sessions", "CASCADE"),
        sa.UniqueConstraint("user_id"),
    )
    op.create_table(
        "password_resets",
        _uuid("id"),
        _uuid("user_id"),
        sa.Column("token_hash", sa.String(64), nullable=False),
        _time("created_at"),
        _time("expires_at"),
        _time("used_at", nullable=True),
        _reference("user_id", "users", "CASCADE"),
        sa.CheckConstraint("length(token_hash) = 64", name="token_hash_sha256_length"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("token_hash"),
    )
    op.create_index(
        "uq_password_resets_one_active",
        "password_resets",
        ["user_id"],
        unique=True,
        postgresql_where=sa.text("used_at IS NULL"),
    )
    op.create_table(
        "email_outbox",
        _uuid("id"),
        sa.Column("kind", sa.String(32), nullable=False),
        sa.Column("to_email", sa.Text(), nullable=False),
        sa.Column("payload", sa.LargeBinary()),
        _uuid("ref_id", nullable=True),
        sa.Column("status", sa.String(16), nullable=False),
        _attempts(),
        _time("next_attempt_at"),
        _time("locked_until", nullable=True),
        _time("expires_at"),
        _time("created_at"),
        _time("sent_at", nullable=True),
        sa.CheckConstraint(
            "kind IN ('register_code', 'reset_link', 'password_changed', 'add_email_code')",
            name="kind_valid",
        ),
        sa.CheckConstraint(
            "status IN ('queued', 'sending', 'sent', 'dead', 'cancelled')", name="status_valid"
        ),
        sa.CheckConstraint("attempts >= 0", name="attempts_nonnegative"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_email_outbox_status_next_attempt", "email_outbox", ["status", "next_attempt_at"]
    )
    op.create_table(
        "auth_throttle",
        sa.Column("scope", sa.String(16), nullable=False),
        sa.Column("key_hmac", sa.String(64), nullable=False),
        _time("window_start"),
        sa.Column("count", sa.Integer(), nullable=False),
        _time("blocked_until", nullable=True),
        sa.CheckConstraint(
            "scope IN ('mail_to', 'reset_to', 'mail_ip', 'mail_day', 'login_id')",
            name="scope_valid",
        ),
        sa.CheckConstraint("count >= 0", name="count_nonnegative"),
        sa.PrimaryKeyConstraint("scope", "key_hmac"),
    )
    op.create_table(
        "security_events",
        _uuid("id"),
        _uuid("user_id", nullable=True),
        sa.Column("kind", sa.String(64), nullable=False),
        _time("created_at"),
        sa.Column("meta", JSONB, server_default=sa.text("'{}'::jsonb"), nullable=False),
        _reference("user_id", "users", "SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )


def downgrade() -> None:
    # Lock first: an address committed after the check would be dropped with the column.
    op.execute("LOCK TABLE users IN ACCESS EXCLUSIVE MODE")
    # Any account that breaks the old credentials_pair has an email, so this covers it too.
    if op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT 1 FROM users WHERE email IS NOT NULL)")):
        raise RuntimeError("Cannot downgrade 0009_email_auth: email accounts exist")

    for table in (
        "security_events",
        "auth_throttle",
        "email_outbox",
        "password_resets",
        "pending_emails",
        "pending_registrations",
    ):
        op.drop_table(table)
    op.create_check_constraint(
        "credentials_pair", "users", "(username IS NULL) = (password_hash IS NULL)"
    )
    for name in ("password_has_identifier", "username_has_password", "email_pair"):
        op.drop_constraint(name, "users", type_="check")
    op.drop_constraint("uq_users_email", "users", type_="unique")
    op.drop_column("users", "email_verified_at")
    op.drop_column("users", "email")
