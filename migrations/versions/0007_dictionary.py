"""Store the offline reader dictionary.

Revision ID: 0007_dictionary
Revises: 0006_textbook_progress
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0007_dictionary"
down_revision: str | Sequence[str] | None = "0006_textbook_progress"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "dictionary_entries",
        sa.Column("lemma", sa.String(64), nullable=False),
        sa.Column("rank", sa.SmallInteger(), nullable=False),
        sa.Column("translation", sa.String(200), nullable=False),
        sa.Column("source", sa.String(16), nullable=False),
        sa.CheckConstraint("rank BETWEEN 1 AND 3", name="rank_range"),
        sa.CheckConstraint("source IN ('glossary', 'wiktionary')", name="source_known"),
        sa.CheckConstraint("lemma = lower(lemma)", name="lemma_lowercase"),
        sa.PrimaryKeyConstraint("lemma", "rank"),
    )
    op.create_table(
        "dictionary_version",
        sa.Column("id", sa.SmallInteger(), nullable=False),
        sa.Column("content_sha256", sa.String(64), nullable=False),
        sa.CheckConstraint("id = 1", name="singleton_row"),
        sa.CheckConstraint("length(content_sha256) = 64", name="content_sha256_length"),
        sa.PrimaryKeyConstraint("id"),
    )


def downgrade() -> None:
    op.drop_table("dictionary_version")
    op.drop_table("dictionary_entries")
