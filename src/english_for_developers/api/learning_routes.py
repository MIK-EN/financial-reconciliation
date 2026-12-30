"""What a student sees: call links, boards and card sets of the teachers."""

from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from english_for_developers.accounts.roles import TEACHER
from english_for_developers.api.auth import current_user_id
from english_for_developers.api.dependencies import get_db, get_now, get_settings
from english_for_developers.api.teacher_cards_routes import CardView
from english_for_developers.settings import Settings
from english_for_developers.storage.mentor_models import (
    Card,
    CardSet,
    CardSetStudent,
    Link,
    LinkStudent,
    TeacherStudent,
)
from english_for_developers.storage.models import User

router = APIRouter(prefix="/api/v1/account", tags=["account"])


class LessonLink(BaseModel):
    id: UUID
    title: str
    url: str = Field(repr=False)


class TeacherLessons(BaseModel):
    teacher_name: str | None
    call: LessonLink | None
    boards: list[LessonLink]


class Learning(BaseModel):
    teachers: list[TeacherLessons]


class LessonCardSet(BaseModel):
    id: UUID
    title: str
    revision: int
    cards: list[CardView]


class LearningCards(BaseModel):
    sets: list[LessonCardSet]


@router.get("/learning", response_model=Learning)
def get_learning(
    request: Request,
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> Learning:
    with db.begin():
        student_id = current_user_id(db, request, settings, now)
        teachers = db.execute(
            select(User.id, User.teacher_name)
            .join(TeacherStudent, TeacherStudent.teacher_id == User.id)
            .where(TeacherStudent.student_id == student_id, User.role == TEACHER)
            .order_by(TeacherStudent.created_at, User.id)
        )
        lessons = {
            teacher_id: TeacherLessons(teacher_name=name, call=None, boards=[])
            for teacher_id, name in teachers
        }
        links = db.scalars(
            select(Link)
            .join(LinkStudent, LinkStudent.link_id == Link.id)
            .where(LinkStudent.student_id == student_id, Link.teacher_id.in_(lessons))
            .order_by(Link.created_at, Link.id)
        )
        for link in links:
            view = LessonLink(id=link.id, title=link.title, url=link.url)
            if link.kind == "call":
                lessons[link.teacher_id].call = view
            else:
                lessons[link.teacher_id].boards.append(view)
        return Learning(teachers=list(lessons.values()))


@router.get("/learning/cards", response_model=LearningCards)
def get_learning_cards(
    request: Request,
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> LearningCards:
    with db.begin():
        student_id = current_user_id(db, request, settings, now)
        # One statement, so a revision always matches the cards sent with it.
        rows = db.execute(
            select(CardSet, Card)
            .join(CardSetStudent, CardSetStudent.set_id == CardSet.id)
            .join(User, User.id == CardSet.teacher_id)
            .outerjoin(Card, Card.set_id == CardSet.id)
            .where(CardSetStudent.student_id == student_id, User.role == TEACHER)
            .order_by(CardSet.created_at, CardSet.id, Card.position, Card.id)
        )
        sets: dict[UUID, LessonCardSet] = {}
        for row, card in rows:
            empty = LessonCardSet(id=row.id, title=row.title, revision=row.revision, cards=[])
            view = sets.setdefault(row.id, empty)
            if card is not None:
                view.cards.append(CardView(id=card.id, front=card.front, back=card.back))
        return LearningCards(sets=list(sets.values()))
