"""The teacher's boards and call links and who they are assigned to."""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Header, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from english_for_developers.api.auth import current_user_id, mutation_user_id
from english_for_developers.api.dependencies import get_db, get_now, get_settings
from english_for_developers.api.errors import ApiError
from english_for_developers.api.teacher_access import require_teacher
from english_for_developers.api.teacher_students_routes import MAX_STUDENTS, printable
from english_for_developers.mentor.urls import check_url
from english_for_developers.settings import Settings
from english_for_developers.storage.mentor_models import (
    LINK_TITLE_MAX,
    Link,
    LinkStudent,
    TeacherStudent,
)

MAX_LINKS = 50

router = APIRouter(prefix="/api/v1/account/teacher/links", tags=["teacher"])

Title = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=LINK_TITLE_MAX),
    AfterValidator(printable),
]
Url = Annotated[str, AfterValidator(check_url)]
Kind = Literal["board", "call"]


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class CreateLinkRequest(_Body):
    kind: Kind
    title: Title
    url: Url = Field(repr=False)


class UpdateLinkRequest(_Body):
    title: Title | None = None
    url: Url | None = Field(default=None, repr=False)


class AssignRequest(_Body):
    student_ids: list[UUID] = Field(max_length=MAX_STUDENTS)


class TeacherLink(BaseModel):
    id: UUID
    kind: Kind
    title: str
    url: str = Field(repr=False)
    student_ids: list[UUID]


class TeacherLinkList(BaseModel):
    links: list[TeacherLink]


def _own_link(db: Session, teacher_id: UUID, link_id: UUID) -> Link:
    # Locked: a change that meets a removal waits and then answers 404, not 500.
    link = db.scalar(
        select(Link).where(Link.id == link_id, Link.teacher_id == teacher_id).with_for_update()
    )
    if link is None:
        raise ApiError(404, "link_not_found", "Link was not found")
    return link


def _views(db: Session, links: list[Link]) -> list[TeacherLink]:
    assigned: dict[UUID, list[UUID]] = {link.id: [] for link in links}
    rows = db.execute(
        select(LinkStudent.link_id, LinkStudent.student_id)
        .where(LinkStudent.link_id.in_(assigned))
        .order_by(LinkStudent.student_id)
    )
    for link_id, student_id in rows:
        assigned[link_id].append(student_id)
    return [
        TeacherLink.model_validate(
            {
                "id": link.id,
                "kind": link.kind,
                "title": link.title,
                "url": link.url,
                "student_ids": assigned[link.id],
            }
        )
        for link in links
    ]


@router.get("", response_model=TeacherLinkList)
def list_links(
    request: Request,
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> TeacherLinkList:
    with db.begin():
        teacher_id = current_user_id(db, request, settings, now)
        require_teacher(db, teacher_id)
        links = db.scalars(
            select(Link).where(Link.teacher_id == teacher_id).order_by(Link.created_at, Link.id)
        )
        return TeacherLinkList(links=_views(db, list(links)))


@router.post("", response_model=TeacherLink, status_code=201)
def create_link(
    body: CreateLinkRequest,
    request: Request,
    origin: str | None = Header(default=None),
    csrf_token: str | None = Header(default=None, alias="X-CSRF-Token"),
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> TeacherLink:
    with db.begin():
        teacher_id = mutation_user_id(db, request, settings, now, origin, csrf_token)
        require_teacher(db, teacher_id, lock=True)
        count = db.scalar(
            select(func.count()).select_from(Link).where(Link.teacher_id == teacher_id)
        )
        assert count is not None
        if count >= MAX_LINKS:
            raise ApiError(409, "links_limit_reached", "The link limit is reached")
        link = Link(
            id=uuid4(),
            teacher_id=teacher_id,
            kind=body.kind,
            title=body.title,
            url=body.url,
            created_at=now,
        )
        db.add(link)
        db.flush()
        return _views(db, [link])[0]


@router.patch("/{link_id}", response_model=TeacherLink)
def update_link(
    link_id: UUID,
    body: UpdateLinkRequest,
    request: Request,
    origin: str | None = Header(default=None),
    csrf_token: str | None = Header(default=None, alias="X-CSRF-Token"),
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> TeacherLink:
    with db.begin():
        teacher_id = mutation_user_id(db, request, settings, now, origin, csrf_token)
        require_teacher(db, teacher_id)
        if body.title is None and body.url is None:
            raise ApiError(422, "nothing_to_change", "Send a title or a url")
        link = _own_link(db, teacher_id, link_id)
        if body.title is not None:
            link.title = body.title
        if body.url is not None:
            link.url = body.url
        return _views(db, [link])[0]


@router.delete("/{link_id}", status_code=204)
def delete_link(
    link_id: UUID,
    request: Request,
    origin: str | None = Header(default=None),
    csrf_token: str | None = Header(default=None, alias="X-CSRF-Token"),
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> None:
    with db.begin():
        teacher_id = mutation_user_id(db, request, settings, now, origin, csrf_token)
        require_teacher(db, teacher_id, lock=True)
        db.delete(_own_link(db, teacher_id, link_id))


@router.put("/{link_id}/students", response_model=TeacherLink)
def assign_students(
    link_id: UUID,
    body: AssignRequest,
    request: Request,
    origin: str | None = Header(default=None),
    csrf_token: str | None = Header(default=None, alias="X-CSRF-Token"),
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> TeacherLink:
    wanted = set(body.student_ids)
    with db.begin():
        teacher_id = mutation_user_id(db, request, settings, now, origin, csrf_token)
        # One assignment of a teacher at a time, or two calls could meet in one student.
        require_teacher(db, teacher_id, lock=True)
        link = _own_link(db, teacher_id, link_id)
        # KEY SHARE: none of these students can be removed before the commit.
        found = db.scalars(
            select(TeacherStudent.student_id)
            .where(
                TeacherStudent.teacher_id == teacher_id,
                TeacherStudent.student_id.in_(wanted),
            )
            .with_for_update(read=True, key_share=True)
        ).all()
        if len(found) != len(wanted):
            raise ApiError(404, "student_not_found", "Student was not found")
        db.execute(delete(LinkStudent).where(LinkStudent.link_id == link.id))
        if link.kind == "call":
            db.execute(
                delete(LinkStudent).where(
                    LinkStudent.teacher_id == teacher_id,
                    LinkStudent.student_id.in_(wanted),
                    LinkStudent.kind == "call",
                )
            )
        db.add_all(
            LinkStudent(link_id=link.id, teacher_id=teacher_id, student_id=student, kind=link.kind)
            for student in wanted
        )
        db.flush()
        return _views(db, [link])[0]
