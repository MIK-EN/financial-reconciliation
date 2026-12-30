"""Card sets of teachers (expand only).

Revision ID: 0014_card_sets
Revises: 0013_links
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0014_card_sets"
down_revision: str | Sequence[str] | None = "0013_links"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _uuid(name: str) -> sa.Column:
    return sa.Column(name, postgresql.UUID(as_uuid=True), nullable=False)


def _fk(table: str, columns: list[str], target: str, refs: list[str], ondelete: str = "CASCADE"):
    name = op.f(f"fk_{table}_{columns[0]}_{target}")
    targets = [f"{target}.{ref}" for ref in refs]
    return sa.ForeignKeyConstraint(columns, targets, name=name, ondelete=ondelete)


def upgrade() -> None:
    op.create_table(
        "card_sets",
        _uuid("id"),
        _uuid("teacher_id"),
        sa.Column("title", sa.String(80), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        _fk("card_sets", ["teacher_id"], "users", ["id"], "RESTRICT"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_card_sets")),
        sa.UniqueConstraint("id", "teacher_id", name=op.f("uq_card_sets_id")),
    )
    op.create_index(op.f("ix_card_sets_teacher_id"), "card_sets", ["teacher_id"])
    op.create_table(
        "cards",
        _uuid("id"),
        _uuid("set_id"),
        sa.Column("front", sa.String(200), nullable=False),
        sa.Column("back", sa.String(200), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        _fk("cards", ["set_id"], "card_sets", ["id"]),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_cards")),
    )
    front = sa.text("lower(front)")
    op.create_index("uq_cards_set_id_front", "cards", ["set_id", front], unique=True)
    pair = ["teacher_id", "student_id"]
    op.create_table(
        "card_set_students",
        _uuid("set_id"),
        _uuid("teacher_id"),
        _uuid("student_id"),
        _fk("card_set_students", ["set_id", "teacher_id"], "card_sets", ["id", "teacher_id"]),
        _fk("card_set_students", pair, "teacher_students", pair),
        sa.PrimaryKeyConstraint("set_id", "student_id", name=op.f("pk_card_set_students")),
    )
    op.create_index("ix_card_set_students_teacher_id", "card_set_students", pair)


def downgrade() -> None:
    op.drop_table("card_set_students")
    op.drop_table("cards")
    op.drop_table("card_sets")
