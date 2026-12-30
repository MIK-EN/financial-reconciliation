"""The teacher's card sets, their cards and who they are assigned to."""

import re
import unicodedata
from collections.abc import Iterator
from contextlib import AbstractContextManager, contextmanager
from datetime import datetime
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Header, Request
from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StringConstraints,
)
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from english_for_developers.api.auth import current_user_id, mutation_user_id
from english_for_developers.api.dependencies import get_db, get_now, get_settings
from english_for_developers.api.errors import ApiError
from english_for_developers.api.teacher_access import require_teacher
from english_for_developers.api.teacher_links_routes import AssignRequest
from english_for_developers.api.teacher_students_routes import printable
from english_for_developers.settings import Settings
from english_for_developers.storage.mentor_models import (
    CARD_TEXT_MAX,
    SET_TITLE_MAX,
    Card,
    CardSet,
    CardSetStudent,
    TeacherStudent,
)

MAX_SETS = 100
MAX_CARDS = 200

router = APIRouter(prefix="/api/v1/account/teacher/card-sets", tags=["teacher"])


_TRIM = StringConstraints(strip_whitespace=True, min_length=1)
_CLEAN = AfterValidator(printable)
Title = Annotated[str, _TRIM, Field(max_length=SET_TITLE_MAX), _CLEAN]


def _same_looking(value: object) -> object:
    """One form for texts that look alike, so the unique index sees them as equal."""
    if not isinstance(value, str):
        return value
    value = unicodedata.normalize("NFC", value)
    spaced = "".join(" " if unicodedata.category(char) == "Zs" else char for char in value)
    return re.sub(" {2,}", " ", spaced)


def _visible(value: str) -> str:
    # Cf alone (zero width, direction marks) shows as an empty card; ZWJ inside emoji is fine.
    if all(unicodedata.category(char) in {"Cf", "Zs"} for char in value):
        raise ValueError("text has nothing to show")
    return value


Text = Annotated[
    str,
    BeforeValidator(_same_looking),
    _TRIM,
    Field(max_length=CARD_TEXT_MAX),
    _CLEAN,
    AfterValidator(_visible),
]


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class SetRequest(_Body):
    title: Title


class CreateCardRequest(_Body):
    front: Text
    back: Text


class UpdateCardRequest(_Body):
    front: Text | None = None
    back: Text | None = None


class CardView(BaseModel):
    id: UUID
    front: str
    back: str


class TeacherCardSet(BaseModel):
    id: UUID
    title: str
    revision: int
    student_ids: list[UUID]
    cards: list[CardView]


class TeacherCardSetList(BaseModel):
    sets: list[TeacherCardSet]


Change = AbstractContextManager[tuple[Session, UUID]]


def teacher_change(
    request: Request,
    origin: str | None = Header(default=None),
    csrf_token: str | None = Header(default=None, alias="X-CSRF-Token"),
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> Change:
    """The transaction of one change.

    The teacher stays locked until commit, so changes of one teacher run one by one:
    counts, positions and revisions cannot be outrun.
    """

    @contextmanager
    def transaction() -> Iterator[tuple[Session, UUID]]:
        with db.begin():
            teacher_id = mutation_user_id(db, request, settings, now, origin, csrf_token)
            require_teacher(db, teacher_id, lock=True)
            yield db, teacher_id

    return transaction()


def _own_set(db: Session, teacher_id: UUID, set_id: UUID) -> CardSet:
    card_set = db.scalar(
        select(CardSet).where(CardSet.id == set_id, CardSet.teacher_id == teacher_id)
    )
    if card_set is None:
        raise ApiError(404, "card_set_not_found", "Card set was not found")
    return card_set


def _own_card(db: Session, card_set: CardSet, card_id: UUID) -> Card:
    card = db.scalar(select(Card).where(Card.id == card_id, Card.set_id == card_set.id))
    if card is None:
        raise ApiError(404, "card_not_found", "Card was not found")
    return card


def _flush_card(db: Session) -> None:
    try:
        db.flush()
    except IntegrityError as exc:
        constraint = getattr(getattr(exc.orig, "diag", None), "constraint_name", None)
        if constraint != "uq_cards_set_id_front":
            raise
        raise ApiError(409, "card_exists", "The set already has this card") from exc


def _empty_view(row: CardSet) -> TeacherCardSet:
    return TeacherCardSet(
        id=row.id, title=row.title, revision=row.revision, student_ids=[], cards=[]
    )


def _views(db: Session, card_sets: list[CardSet]) -> list[TeacherCardSet]:
    views = {row.id: _empty_view(row) for row in card_sets}
    cards = select(Card).where(Card.set_id.in_(views)).order_by(Card.position, Card.id)
    for card in db.scalars(cards):
        views[card.set_id].cards.append(CardView(id=card.id, front=card.front, back=card.back))
    rows = db.execute(
        select(CardSetStudent.set_id, CardSetStudent.student_id)
        .where(CardSetStudent.set_id.in_(views))
        .order_by(CardSetStudent.student_id)
    )
    for set_id, student_id in rows:
        views[set_id].student_ids.append(student_id)
    return list(views.values())


@router.get("", response_model=TeacherCardSetList)
def list_card_sets(
    request: Request,
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> TeacherCardSetList:
    with db.begin():
        teacher_id = current_user_id(db, request, settings, now)
        require_teacher(db, teacher_id)
        card_sets = db.scalars(
            select(CardSet)
            .where(CardSet.teacher_id == teacher_id)
            .order_by(CardSet.created_at, CardSet.id)
        )
        return TeacherCardSetList(sets=_views(db, list(card_sets)))


@router.post("", response_model=TeacherCardSet, status_code=201)
def create_card_set(
    body: SetRequest,
    change: Change = Depends(teacher_change),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
) -> TeacherCardSet:
    with change as (db, teacher_id):
        count = db.scalar(
            select(func.count()).select_from(CardSet).where(CardSet.teacher_id == teacher_id)
        )
        assert count is not None
        if count >= MAX_SETS:
            raise ApiError(409, "card_sets_limit_reached", "The card set limit is reached")
        card_set = CardSet(id=uuid4(), teacher_id=teacher_id, revision=1, created_at=now)
        card_set.title = body.title
        db.add(card_set)
        db.flush()
        return _views(db, [card_set])[0]


@router.patch("/{set_id}", response_model=TeacherCardSet)
def rename_card_set(
    set_id: UUID,
    body: SetRequest,
    change: Change = Depends(teacher_change),  # noqa: B008
) -> TeacherCardSet:
    with change as (db, teacher_id):
        card_set = _own_set(db, teacher_id, set_id)
        card_set.title = body.title
        return _views(db, [card_set])[0]


@router.delete("/{set_id}", status_code=204)
def delete_card_set(
    set_id: UUID,
    change: Change = Depends(teacher_change),  # noqa: B008
) -> None:
    with change as (db, teacher_id):
        db.delete(_own_set(db, teacher_id, set_id))


@router.post("/{set_id}/cards", response_model=TeacherCardSet, status_code=201)
def add_card(
    set_id: UUID,
    body: CreateCardRequest,
    change: Change = Depends(teacher_change),  # noqa: B008
) -> TeacherCardSet:
    with change as (db, teacher_id):
        card_set = _own_set(db, teacher_id, set_id)
        count, last = db.execute(
            select(func.count(), func.max(Card.position)).where(Card.set_id == card_set.id)
        ).one()
        if count >= MAX_CARDS:
            raise ApiError(409, "cards_limit_reached", "The card limit is reached")
        position = (last or 0) + 1
        db.add(Card(id=uuid4(), set_id=card_set.id, position=position, **body.model_dump()))
        card_set.revision += 1
        _flush_card(db)
        return _views(db, [card_set])[0]


@router.patch("/{set_id}/cards/{card_id}", response_model=TeacherCardSet)
def update_card(
    set_id: UUID,
    card_id: UUID,
    body: UpdateCardRequest,
    change: Change = Depends(teacher_change),  # noqa: B008
) -> TeacherCardSet:
    with change as (db, teacher_id):
        if body.front is None and body.back is None:
            raise ApiError(422, "nothing_to_change", "Send a front or a back")
        card_set = _own_set(db, teacher_id, set_id)
        card = _own_card(db, card_set, card_id)
        front = card.front if body.front is None else body.front
        back = card.back if body.back is None else body.back
        # The same text again is not a change and keeps the student's progress.
        if (front, back) != (card.front, card.back):
            card.front, card.back = front, back
            card_set.revision += 1
            _flush_card(db)
        return _views(db, [card_set])[0]


@router.delete("/{set_id}/cards/{card_id}", status_code=204)
def delete_card(
    set_id: UUID,
    card_id: UUID,
    change: Change = Depends(teacher_change),  # noqa: B008
) -> None:
    with change as (db, teacher_id):
        card_set = _own_set(db, teacher_id, set_id)
        db.delete(_own_card(db, card_set, card_id))
        card_set.revision += 1


@router.put("/{set_id}/students", response_model=TeacherCardSet)
def assign_students(
    set_id: UUID,
    body: AssignRequest,
    change: Change = Depends(teacher_change),  # noqa: B008
) -> TeacherCardSet:
    wanted = set(body.student_ids)
    with change as (db, teacher_id):
        card_set = _own_set(db, teacher_id, set_id)
        found = db.scalars(
            select(TeacherStudent.student_id).where(
                TeacherStudent.teacher_id == teacher_id,
                TeacherStudent.student_id.in_(wanted),
            )
        ).all()
        if len(found) != len(wanted):
            raise ApiError(404, "student_not_found", "Student was not found")
        db.execute(delete(CardSetStudent).where(CardSetStudent.set_id == card_set.id))
        db.add_all(
            CardSetStudent(set_id=card_set.id, teacher_id=teacher_id, student_id=student)
            for student in wanted
        )
        db.flush()
        return _views(db, [card_set])[0]
