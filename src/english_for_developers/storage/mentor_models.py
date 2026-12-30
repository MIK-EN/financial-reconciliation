"""Tables of the teacher cabinet."""

from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PostgreSQLUUID
from sqlalchemy.orm import Mapped, mapped_column

from english_for_developers.mentor.urls import URL_MAX
from english_for_developers.storage.models import Base

DISPLAY_NAME_MAX = 80
LINK_TITLE_MAX = 80
SET_TITLE_MAX = 80
CARD_TEXT_MAX = 200


class TeacherStudent(Base):
    __tablename__ = "teacher_students"
    __table_args__ = (CheckConstraint("teacher_id <> student_id", name="not_self"),)

    teacher_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        primary_key=True,
    )
    student_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True),
        ForeignKey("users.id", ondelete="RESTRICT"),
        primary_key=True,
        index=True,
    )
    display_name: Mapped[str] = mapped_column(String(DISPLAY_NAME_MAX), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class Link(Base):
    """A board or a call link of a teacher."""

    __tablename__ = "links"
    __table_args__ = (
        CheckConstraint("kind IN ('board', 'call')", name="kind"),
        # The target of the foreign key that keeps link_students.kind truthful.
        UniqueConstraint("id", "teacher_id", "kind"),
    )

    id: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True), primary_key=True)
    teacher_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), index=True
    )
    kind: Mapped[str] = mapped_column(String(8), nullable=False)
    title: Mapped[str] = mapped_column(String(LINK_TITLE_MAX), nullable=False)
    url: Mapped[str] = mapped_column(String(URL_MAX), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class LinkStudent(Base):
    """A link assigned to one student of its teacher."""

    __tablename__ = "link_students"
    __table_args__ = (
        ForeignKeyConstraint(
            ["link_id", "teacher_id", "kind"],
            ["links.id", "links.teacher_id", "links.kind"],
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["teacher_id", "student_id"],
            ["teacher_students.teacher_id", "teacher_students.student_id"],
            ondelete="CASCADE",
        ),
        Index("ix_link_students_teacher_id", "teacher_id", "student_id"),
        Index(
            "uq_link_students_one_call",
            "teacher_id",
            "student_id",
            unique=True,
            postgresql_where=text("kind = 'call'"),
        ),
    )

    link_id: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True), primary_key=True)
    teacher_id: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True), nullable=False)
    student_id: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True), primary_key=True)
    kind: Mapped[str] = mapped_column(String(8), nullable=False)


class CardSet(Base):
    """A block of cards of a teacher."""

    __tablename__ = "card_sets"
    __table_args__ = (UniqueConstraint("id", "teacher_id"),)

    id: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True), primary_key=True)
    teacher_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), index=True
    )
    title: Mapped[str] = mapped_column(String(SET_TITLE_MAX), nullable=False)
    # Grows with every change of the cards: the student's progress is keyed by it.
    revision: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class Card(Base):
    __tablename__ = "cards"
    __table_args__ = (Index("uq_cards_set_id_front", "set_id", text("lower(front)"), unique=True),)

    id: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True), primary_key=True)
    set_id: Mapped[UUID] = mapped_column(
        PostgreSQLUUID(as_uuid=True), ForeignKey("card_sets.id", ondelete="CASCADE")
    )
    front: Mapped[str] = mapped_column(String(CARD_TEXT_MAX), nullable=False)
    back: Mapped[str] = mapped_column(String(CARD_TEXT_MAX), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False)


class CardSetStudent(Base):
    """A card set assigned to one student of its teacher."""

    __tablename__ = "card_set_students"
    __table_args__ = (
        ForeignKeyConstraint(
            ["set_id", "teacher_id"],
            ["card_sets.id", "card_sets.teacher_id"],
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["teacher_id", "student_id"],
            ["teacher_students.teacher_id", "teacher_students.student_id"],
            ondelete="CASCADE",
        ),
        Index("ix_card_set_students_teacher_id", "teacher_id", "student_id"),
    )

    set_id: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True), primary_key=True)
    teacher_id: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True), nullable=False)
    student_id: Mapped[UUID] = mapped_column(PostgreSQLUUID(as_uuid=True), primary_key=True)
