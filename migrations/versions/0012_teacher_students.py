"""Links between teachers and their students (expand only).

Revision ID: 0012_teacher_students
Revises: 0011_roles
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0012_teacher_students"
down_revision: str | Sequence[str] | None = "0011_roles"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "teacher_students",
        sa.Column("teacher_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("student_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("display_name", sa.String(80), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("teacher_id <> student_id", name=op.f("ck_teacher_students_not_self")),
        sa.ForeignKeyConstraint(
            ["teacher_id"],
            ["users.id"],
            name=op.f("fk_teacher_students_teacher_id_users"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["student_id"],
            ["users.id"],
            name=op.f("fk_teacher_students_student_id_users"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("teacher_id", "student_id", name=op.f("pk_teacher_students")),
    )
    op.create_index(op.f("ix_teacher_students_student_id"), "teacher_students", ["student_id"])


def downgrade() -> None:
    op.drop_table("teacher_students")
