"""Teacher role and the student code (expand only).

Revision ID: 0011_roles
Revises: 0010_word_activity
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0011_roles"
down_revision: str | Sequence[str] | None = "0010_word_activity"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # The server default lets the previous code keep inserting accounts.
    op.add_column(
        "users", sa.Column("role", sa.String(16), server_default="student", nullable=False)
    )
    op.add_column("users", sa.Column("student_code", sa.String(8), nullable=True))
    op.add_column("users", sa.Column("teacher_name", sa.Text(), nullable=True))
    op.create_check_constraint(
        op.f("ck_users_role_valid"), "users", "role IN ('student', 'teacher')"
    )
    op.create_unique_constraint(op.f("uq_users_student_code"), "users", ["student_code"])


def downgrade() -> None:
    op.drop_constraint(op.f("uq_users_student_code"), "users", type_="unique")
    op.drop_constraint(op.f("ck_users_role_valid"), "users", type_="check")
    op.drop_column("users", "teacher_name")
    op.drop_column("users", "student_code")
    op.drop_column("users", "role")
