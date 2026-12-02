"""Add account activity and trainer answers without changing existing tables."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0005_account_activity"
down_revision = "0004_trainer"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "activity_events",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "user_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("source_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "content_version",
            sa.String(64),
            sa.ForeignKey("trainer_bundles.version", ondelete="RESTRICT"),
        ),
        sa.Column("exercise_id", sa.String(128)),
        sa.Column("option_id", sa.String(128)),
        sa.Column("correct", sa.Boolean()),
        sa.UniqueConstraint("user_id", "kind", "source_id"),
        sa.CheckConstraint("kind IN ('login', 'onboarding', 'trainer')", name="kind_valid"),
        sa.CheckConstraint(
            "(kind = 'trainer' AND content_version IS NOT NULL AND exercise_id IS NOT NULL "
            "AND option_id IS NOT NULL AND correct IS NOT NULL) OR "
            "(kind != 'trainer' AND content_version IS NULL AND exercise_id IS NULL "
            "AND option_id IS NULL AND correct IS NULL)",
            name="answer_fields_consistent",
        ),
    )
    op.create_index("ix_activity_events_user_time", "activity_events", ["user_id", "created_at"])


def downgrade() -> None:
    op.drop_table("activity_events")
