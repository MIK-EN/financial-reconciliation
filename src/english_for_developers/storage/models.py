"""PostgreSQL schema for immutable content and onboarding progress."""

from datetime import date, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    MetaData,
    Numeric,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PostgreSQLUUID
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    metadata = MetaData(
        naming_convention={
            "ix": "ix_%(table_name)s_%(column_0_name)s",
            "uq": "uq_%(table_name)s_%(column_0_name)s",
            "ck": "ck_%(table_name)s_%(constraint_name)s",
            "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
            "pk": "pk_%(table_name)s",
        }
    )


class ContentBundle(Base):
    __tablename__ = "content_bundles"
    __table_args__ = (
        UniqueConstraint("content_hash", name="uq_content_bundles_content_hash"),
        CheckConstraint("length(content_hash) = 64", name="content_hash_sha256_length"),
    )

    version: Mapped[str] = mapped_column(String(64), primary_key=True)
    content_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    normalization_version: Mapped[str] = mapped_column(String(64), nullable=False)
    policy_version: Mapped[str] = mapped_column(String(64), nullable=False)
    content_json: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class ContentSettings(Base):
    __tablename__ = "content_settings"
    __table_args__ = (
        CheckConstraint("id = 1", name="singleton_row"),
        CheckConstraint("threshold_percent BETWEEN 0 AND 100", name="threshold_range"),
    )

    id: Mapped[int] = mapped_column(SmallInteger, primary_key=True)
    active_version: Mapped[str] = mapped_column(
        ForeignKey("content_bundles.version", ondelete="RESTRICT"), nullable=False
    )
    threshold_percent: Mapped[int] = mapped_column(SmallInteger, nullable=False)


class TrainerBundle(Base):
    __tablename__ = "trainer_bundles"
    __table_args__ = (
        CheckConstraint("length(content_hash) = 64", name="content_hash_sha256_length"),
    )

    version: Mapped[str] = mapped_column(String(64), primary_key=True)
    content_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    content_json: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class TrainerSettings(Base):
    __tablename__ = "trainer_settings"
    __table_args__ = (CheckConstraint("id = 1", name="singleton_row"),)

    id: Mapped[int] = mapped_column(SmallInteger, primary_key=True)
    active_version: Mapped[str] = mapped_column(
        ForeignKey("trainer_bundles.version", ondelete="RESTRICT"), nullable=False
    )


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        UniqueConstraint("username", name="uq_users_username"),
        UniqueConstraint("email", name="uq_users_email"),
        UniqueConstraint("student_code", name="uq_users_student_code"),
        CheckConstraint("role IN ('student', 'teacher')", name="role_valid"),
        CheckConstraint("(email IS NULL) = (email_verified_at IS NULL)", name="email_pair"),
        CheckConstraint(
            "username IS NULL OR password_hash IS NOT NULL", name="username_has_password"
        ),
        CheckConstraint(
            "password_hash IS NULL OR username IS NOT NULL OR email IS NOT NULL",
            name="password_has_identifier",
        ),
        ForeignKeyConstraint(
            ["current_run_id", "id"],
            ["onboarding_runs.id", "onboarding_runs.user_id"],
            name="fk_users_current_run_owned",
            ondelete="RESTRICT",
            deferrable=True,
            initially="DEFERRED",
            use_alter=True,
        ),
    )

    id: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True), primary_key=True)
    username: Mapped[str | None] = mapped_column(String(32))
    password_hash: Mapped[str | None] = mapped_column(String(255))
    current_run_id: Mapped[UUID | None] = mapped_column(PostgreSQLUUID(as_uuid=True))
    email: Mapped[str | None] = mapped_column(Text)
    email_verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    role: Mapped[str] = mapped_column(String(16), nullable=False, server_default="student")
    student_code: Mapped[str | None] = mapped_column(String(8))
    teacher_name: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class AuthIdentity(Base):
    __tablename__ = "auth_identities"
    __table_args__ = (
        UniqueConstraint("provider", "subject", name="uq_auth_identities_provider_subject"),
        CheckConstraint("provider IN ('telegram')", name="provider_valid"),
        CheckConstraint("length(subject) > 0", name="subject_not_empty"),
    )

    id: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True), primary_key=True)
    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    provider: Mapped[str] = mapped_column(String(16), nullable=False)
    subject: Mapped[str] = mapped_column(String(128), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class ActivityEvent(Base):
    __tablename__ = "activity_events"
    __table_args__ = (
        UniqueConstraint("user_id", "kind", "source_id"),
        Index("ix_activity_events_user_time", "user_id", "created_at"),
        CheckConstraint(
            "kind IN ('login', 'onboarding', 'trainer', 'word_saved', 'word_reviewed')",
            name="kind_valid",
        ),
        CheckConstraint(
            "(kind = 'trainer' AND content_version IS NOT NULL AND exercise_id IS NOT NULL "
            "AND option_id IS NOT NULL AND correct IS NOT NULL) OR "
            "(kind != 'trainer' AND content_version IS NULL AND exercise_id IS NULL "
            "AND option_id IS NULL AND correct IS NULL)",
            name="answer_fields_consistent",
        ),
    )

    id: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True), primary_key=True)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    kind: Mapped[str] = mapped_column(String(16))
    source_id: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    content_version: Mapped[str | None] = mapped_column(
        ForeignKey("trainer_bundles.version", ondelete="RESTRICT")
    )
    exercise_id: Mapped[str | None] = mapped_column(String(128))
    option_id: Mapped[str | None] = mapped_column(String(128))
    correct: Mapped[bool | None] = mapped_column()


class TextbookRelease(Base):
    __tablename__ = "textbook_releases"

    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    unit_number: Mapped[int] = mapped_column(SmallInteger, primary_key=True)
    released_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class TextbookProgress(Base):
    __tablename__ = "textbook_progress"
    __table_args__ = (
        CheckConstraint("seen_count >= 1", name="seen_count_positive"),
        CheckConstraint("interval_days >= 1", name="interval_positive"),
    )

    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    card_id: Mapped[str] = mapped_column(String(24), primary_key=True)
    seen_count: Mapped[int] = mapped_column(nullable=False)
    interval_days: Mapped[int] = mapped_column(nullable=False)
    due_on: Mapped[date] = mapped_column(Date, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class BrowserSession(Base):
    __tablename__ = "browser_sessions"
    __table_args__ = (
        UniqueConstraint("token_hash", name="uq_browser_sessions_token_hash"),
        CheckConstraint("kind IN ('anonymous', 'authenticated')", name="kind_valid"),
        CheckConstraint("length(token_hash) = 64", name="token_hash_sha256_length"),
        CheckConstraint(
            "(kind = 'anonymous' AND user_id IS NULL) OR "
            "(kind = 'authenticated' AND user_id IS NOT NULL)",
            name="owner_matches_kind",
        ),
        CheckConstraint(
            "(telegram_nonce_hash IS NULL AND telegram_nonce_expires_at IS NULL) OR "
            "(telegram_nonce_hash IS NOT NULL AND telegram_nonce_expires_at IS NOT NULL "
            "AND length(telegram_nonce_hash) = 64 AND kind = 'anonymous')",
            name="telegram_nonce_valid",
        ),
    )

    id: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True), primary_key=True)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    user_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    csrf_secret: Mapped[str] = mapped_column(String(128), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    telegram_nonce_hash: Mapped[str | None] = mapped_column(String(64))
    telegram_nonce_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class OnboardingRun(Base):
    __tablename__ = "onboarding_runs"
    __table_args__ = (
        UniqueConstraint("anonymous_session_id", name="uq_onboarding_runs_anonymous_session_id"),
        UniqueConstraint("id", "user_id", name="uq_onboarding_runs_id_user_id"),
        ForeignKeyConstraint(
            ["current_step_id", "id"],
            ["onboarding_steps.id", "onboarding_steps.run_id"],
            name="fk_onboarding_runs_current_step",
            ondelete="RESTRICT",
            deferrable=True,
            initially="DEFERRED",
            use_alter=True,
        ),
        CheckConstraint("threshold_percent BETWEEN 0 AND 100", name="threshold_range"),
        CheckConstraint("status IN ('active', 'completed')", name="status_valid"),
        CheckConstraint("revision >= 0", name="revision_nonnegative"),
        CheckConstraint(
            "(status = 'active' AND completed_at IS NULL AND recommended_level IS NULL "
            "AND selected_level IS NULL AND reason_code IS NULL) OR "
            "(status = 'completed' AND completed_at IS NOT NULL "
            "AND recommended_level IS NOT NULL AND selected_level IS NOT NULL "
            "AND reason_code IS NOT NULL)",
            name="completion_fields_consistent",
        ),
        CheckConstraint(
            "(user_id IS NULL AND claimed_at IS NULL) OR "
            "(user_id IS NOT NULL AND claimed_at IS NOT NULL AND status = 'completed')",
            name="claim_fields_consistent",
        ),
    )

    id: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True), primary_key=True)
    anonymous_session_id: Mapped[UUID] = mapped_column(
        ForeignKey("browser_sessions.id", ondelete="RESTRICT"), nullable=False
    )
    user_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    content_version: Mapped[str] = mapped_column(
        ForeignKey("content_bundles.version", ondelete="RESTRICT"), nullable=False
    )
    normalization_version: Mapped[str] = mapped_column(String(64), nullable=False)
    policy_version: Mapped[str] = mapped_column(String(64), nullable=False)
    threshold_percent: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    current_step_id: Mapped[UUID | None] = mapped_column(PostgreSQLUUID(as_uuid=True))
    recommended_level: Mapped[str | None] = mapped_column(String(32))
    selected_level: Mapped[str | None] = mapped_column(String(32))
    reason_code: Mapped[str | None] = mapped_column(String(64))
    revision: Mapped[int] = mapped_column(nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    claimed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class OnboardingStep(Base):
    __tablename__ = "onboarding_steps"
    __table_args__ = (
        UniqueConstraint("run_id", "ordinal", name="uq_onboarding_steps_run_ordinal"),
        UniqueConstraint("run_id", "text_id", name="uq_onboarding_steps_run_text"),
        UniqueConstraint("id", "run_id", name="uq_onboarding_steps_id_run"),
        ForeignKeyConstraint(["run_id"], ["onboarding_runs.id"], ondelete="RESTRICT"),
        CheckConstraint("ordinal BETWEEN 1 AND 4", name="ordinal_range"),
        CheckConstraint(
            "(answer_mode IS NULL AND unknown_word_ids IS NULL AND unknown_count IS NULL "
            "AND total_word_count IS NULL AND accessible IS NULL AND answered_at IS NULL) "
            "OR (answer_mode IN ('all_known', 'unknown_words') "
            "AND unknown_word_ids IS NOT NULL AND unknown_count IS NOT NULL "
            "AND total_word_count IS NOT NULL AND accessible IS NOT NULL "
            "AND answered_at IS NOT NULL AND jsonb_typeof(unknown_word_ids) = 'array' "
            "AND jsonb_array_length(unknown_word_ids) = unknown_count "
            "AND unknown_count BETWEEN 0 AND total_word_count AND total_word_count > 0 "
            "AND ((answer_mode = 'all_known' AND unknown_count = 0) OR "
            "(answer_mode = 'unknown_words' AND unknown_count > 0)))",
            name="answer_consistency",
        ),
    )

    id: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True), primary_key=True)
    run_id: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True), nullable=False)
    ordinal: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    text_id: Mapped[str] = mapped_column(String(32), nullable=False)
    answer_mode: Mapped[str | None] = mapped_column(String(16))
    unknown_word_ids: Mapped[list[str] | None] = mapped_column(JSONB(none_as_null=True))
    unknown_count: Mapped[int | None] = mapped_column(SmallInteger)
    total_word_count: Mapped[int | None] = mapped_column(SmallInteger)
    accessible: Mapped[bool | None] = mapped_column()
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    answered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


Index(
    "uq_onboarding_steps_one_unanswered_per_run",
    OnboardingStep.run_id,
    unique=True,
    postgresql_where=text("answered_at IS NULL"),
)


class DictionaryEntry(Base):
    __tablename__ = "dictionary_entries"
    __table_args__ = (
        CheckConstraint("rank BETWEEN 1 AND 3", name="rank_range"),
        CheckConstraint("source IN ('glossary', 'wiktionary')", name="source_known"),
        CheckConstraint("lemma = lower(lemma)", name="lemma_lowercase"),
    )

    lemma: Mapped[str] = mapped_column(String(64), primary_key=True)
    rank: Mapped[int] = mapped_column(SmallInteger, primary_key=True)
    translation: Mapped[str] = mapped_column(String(200), nullable=False)
    source: Mapped[str] = mapped_column(String(16), nullable=False)


class DictionaryVersion(Base):
    __tablename__ = "dictionary_version"
    __table_args__ = (
        CheckConstraint("id = 1", name="singleton_row"),
        CheckConstraint("length(content_sha256) = 64", name="content_sha256_length"),
    )

    id: Mapped[int] = mapped_column(SmallInteger, primary_key=True)
    content_sha256: Mapped[str] = mapped_column(String(64), nullable=False)


class Document(Base):
    __tablename__ = "documents"
    __table_args__ = (
        UniqueConstraint("user_id", "text_sha256", name="uq_documents_user_text"),
        UniqueConstraint("id", "user_id", name="uq_documents_id_user"),
        Index("ix_documents_user_created", "user_id", "created_at"),
        CheckConstraint("last_paragraph >= 0", name="last_paragraph_nonnegative"),
        CheckConstraint("word_count >= 0", name="word_count_nonnegative"),
        CheckConstraint("length(text_sha256) = 64", name="text_sha256_length"),
    )

    id: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True), primary_key=True)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    title: Mapped[str] = mapped_column(String(300), nullable=False)
    source_url: Mapped[str | None] = mapped_column(String(2048))
    text_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    word_count: Mapped[int] = mapped_column(nullable=False)
    last_paragraph: Mapped[int] = mapped_column(nullable=False, server_default="0")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class UserWord(Base):
    __tablename__ = "user_words"
    __table_args__ = (
        UniqueConstraint("user_id", "lemma", name="uq_user_words_user_lemma"),
        Index("ix_user_words_user_due", "user_id", "due_at"),
        CheckConstraint("lemma = lower(lemma)", name="lemma_lowercase"),
        CheckConstraint("ease >= 1.3", name="ease_minimum"),
        CheckConstraint("interval_days >= 0", name="interval_nonnegative"),
        CheckConstraint("repetitions >= 0 AND review_count >= 0", name="counters_nonnegative"),
    )

    id: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True), primary_key=True)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    lemma: Mapped[str] = mapped_column(String(64), nullable=False)
    translation: Mapped[str] = mapped_column(String(200), nullable=False)
    ease: Mapped[Decimal] = mapped_column(Numeric(4, 2), nullable=False, server_default="2.5")
    interval_days: Mapped[int] = mapped_column(nullable=False, server_default="0")
    repetitions: Mapped[int] = mapped_column(nullable=False, server_default="0")
    review_count: Mapped[int] = mapped_column(nullable=False, server_default="0")
    due_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class WordOccurrence(Base):
    __tablename__ = "word_occurrences"
    __table_args__ = (
        UniqueConstraint("word_id", "document_id", name="uq_word_occurrences_word_document"),
        Index("ix_word_occurrences_document_id", "document_id"),
        ForeignKeyConstraint(
            ["document_id", "user_id"],
            ["documents.id", "documents.user_id"],
            name="fk_word_occurrences_document_owned",
            ondelete="SET NULL (document_id)",
        ),
    )

    id: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True), primary_key=True)
    word_id: Mapped[UUID] = mapped_column(ForeignKey("user_words.id", ondelete="CASCADE"))
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    document_id: Mapped[UUID | None] = mapped_column(PostgreSQLUUID(as_uuid=True))
    sentence: Mapped[str] = mapped_column(String(500), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
