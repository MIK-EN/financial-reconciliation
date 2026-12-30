"""Boards and call links of teachers (expand only).

Revision ID: 0013_links
Revises: 0012_teacher_students
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0013_links"
down_revision: str | Sequence[str] | None = "0012_teacher_students"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "links",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("teacher_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("kind", sa.String(8), nullable=False),
        sa.Column("title", sa.String(80), nullable=False),
        sa.Column("url", sa.String(2000), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("kind IN ('board', 'call')", name=op.f("ck_links_kind")),
        sa.ForeignKeyConstraint(
            ["teacher_id"],
            ["users.id"],
            name=op.f("fk_links_teacher_id_users"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_links")),
        sa.UniqueConstraint("id", "teacher_id", "kind", name=op.f("uq_links_id")),
    )
    op.create_index(op.f("ix_links_teacher_id"), "links", ["teacher_id"])
    op.create_table(
        "link_students",
        sa.Column("link_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("teacher_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("student_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("kind", sa.String(8), nullable=False),
        sa.ForeignKeyConstraint(
            ["link_id", "teacher_id", "kind"],
            ["links.id", "links.teacher_id", "links.kind"],
            name=op.f("fk_link_students_link_id_links"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["teacher_id", "student_id"],
            ["teacher_students.teacher_id", "teacher_students.student_id"],
            name=op.f("fk_link_students_teacher_id_teacher_students"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("link_id", "student_id", name=op.f("pk_link_students")),
    )
    op.create_index("ix_link_students_teacher_id", "link_students", ["teacher_id", "student_id"])
    op.create_index(
        "uq_link_students_one_call",
        "link_students",
        ["teacher_id", "student_id"],
        unique=True,
        postgresql_where=sa.text("kind = 'call'"),
    )


def downgrade() -> None:
    op.drop_table("link_students")
    op.drop_table("links")
