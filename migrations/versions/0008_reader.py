"""Store reader documents, the personal word bank and its occurrences.

Revision ID: 0008_reader
Revises: 0007_dictionary
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision: str = "0008_reader"
down_revision: str | Sequence[str] | None = "0007_dictionary"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "documents",
        sa.Column("id", UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", UUID(as_uuid=True), nullable=False),
        sa.Column("title", sa.String(300), nullable=False),
        sa.Column("source_url", sa.String(2048)),
        sa.Column("text_sha256", sa.String(64), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("word_count", sa.Integer(), nullable=False),
        sa.Column("last_paragraph", sa.Integer(), server_default="0", nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("last_paragraph >= 0", name="last_paragraph_nonnegative"),
        sa.CheckConstraint("word_count >= 0", name="word_count_nonnegative"),
        sa.CheckConstraint("length(text_sha256) = 64", name="text_sha256_length"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "text_sha256", name="uq_documents_user_text"),
        sa.UniqueConstraint("id", "user_id", name="uq_documents_id_user"),
    )
    op.create_index("ix_documents_user_created", "documents", ["user_id", "created_at"])
    op.create_table(
        "user_words",
        sa.Column("id", UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", UUID(as_uuid=True), nullable=False),
        sa.Column("lemma", sa.String(64), nullable=False),
        sa.Column("translation", sa.String(200), nullable=False),
        sa.Column("ease", sa.Numeric(4, 2), server_default="2.5", nullable=False),
        sa.Column("interval_days", sa.Integer(), server_default="0", nullable=False),
        sa.Column("repetitions", sa.Integer(), server_default="0", nullable=False),
        sa.Column("review_count", sa.Integer(), server_default="0", nullable=False),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("lemma = lower(lemma)", name="lemma_lowercase"),
        sa.CheckConstraint("ease >= 1.3", name="ease_minimum"),
        sa.CheckConstraint("interval_days >= 0", name="interval_nonnegative"),
        sa.CheckConstraint("repetitions >= 0 AND review_count >= 0", name="counters_nonnegative"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "lemma", name="uq_user_words_user_lemma"),
    )
    op.create_index("ix_user_words_user_due", "user_words", ["user_id", "due_at"])
    op.create_table(
        "word_occurrences",
        sa.Column("id", UUID(as_uuid=True), nullable=False),
        sa.Column("word_id", UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", UUID(as_uuid=True), nullable=False),
        sa.Column("document_id", UUID(as_uuid=True)),
        sa.Column("sentence", sa.String(500), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["word_id"], ["user_words.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["document_id", "user_id"],
            ["documents.id", "documents.user_id"],
            name="fk_word_occurrences_document_owned",
            ondelete="SET NULL (document_id)",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("word_id", "document_id", name="uq_word_occurrences_word_document"),
    )
    op.create_index("ix_word_occurrences_document_id", "word_occurrences", ["document_id"])


def downgrade() -> None:
    op.drop_table("word_occurrences")
    op.drop_index("ix_user_words_user_due", table_name="user_words")
    op.drop_table("user_words")
    op.drop_index("ix_documents_user_created", table_name="documents")
    op.drop_table("documents")
