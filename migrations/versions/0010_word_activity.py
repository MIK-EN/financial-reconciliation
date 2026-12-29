"""Count saved and reviewed words as account activity (expand only).

Revision ID: 0010_word_activity
Revises: 0009_email_auth
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0010_word_activity"
down_revision: str | Sequence[str] | None = "0009_email_auth"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CONSTRAINT = "ck_activity_events_kind_valid"
OLD_KINDS = "'login', 'onboarding', 'trainer'"
NEW_KINDS = f"{OLD_KINDS}, 'word_saved', 'word_reviewed'"


def _allow(kinds: str) -> None:
    op.drop_constraint(op.f(CONSTRAINT), "activity_events", type_="check")
    op.create_check_constraint(op.f(CONSTRAINT), "activity_events", f"kind IN ({kinds})")


def upgrade() -> None:
    _allow(NEW_KINDS)


def downgrade() -> None:
    # The old constraint would reject these rows; only the heatmap history is lost.
    op.execute("DELETE FROM activity_events WHERE kind IN ('word_saved', 'word_reviewed')")
    _allow(OLD_KINDS)
