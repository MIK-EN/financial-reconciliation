"""The teacher's list of students."""

import unicodedata
from datetime import datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from english_for_developers.accounts.roles import (
    CODE_ALPHABET,
    CODE_LENGTH,
    find_user_id,
    normalize_code,
)
from english_for_developers.api.auth import current_user_id, mutation_user_id
from english_for_developers.api.dependencies import get_db, get_now, get_settings
from english_for_developers.api.errors import ApiError
from english_for_developers.api.teacher_access import require_teacher
from english_for_developers.settings import Settings
from english_for_developers.storage.mentor_models import DISPLAY_NAME_MAX, TeacherStudent

MAX_STUDENTS = 100

router = APIRouter(prefix="/api/v1/account/teacher/students", tags=["teacher"])


def printable(value: str) -> str:
    # Cs: a lone surrogate cannot be stored either.
    if any(unicodedata.category(char) in {"Cc", "Cs"} for char in value):
        raise ValueError("control characters are not allowed")
    return value


DisplayName = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=DISPLAY_NAME_MAX),
    AfterValidator(printable),
]


class AddStudentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    code: str = Field(min_length=1, max_length=32, repr=False)
    display_name: DisplayName


class RenameStudentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    display_name: DisplayName


class Student(BaseModel):
    student_id: UUID
    display_name: str


class StudentList(BaseModel):
    students: list[Student]


def _not_found() -> ApiError:
    # One answer for an unknown code and for another teacher's student.
    return ApiError(404, "student_not_found", "Student was not found")


def _own_student(db: Session, teacher_id: UUID, student_id: UUID) -> TeacherStudent:
    # Locked: a rename that meets a removal waits and then answers 404, not 500.
    row = db.get(TeacherStudent, (teacher_id, student_id), with_for_update=True)
    if row is None:
        raise _not_found()
    return row


def _view(row: TeacherStudent) -> Student:
    return Student(student_id=row.student_id, display_name=row.display_name)


@router.get("", response_model=StudentList)
def list_students(
    request: Request,
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> StudentList:
    with db.begin():
        teacher_id = current_user_id(db, request, settings, now)
        require_teacher(db, teacher_id)
        rows = db.scalars(
            select(TeacherStudent)
            .where(TeacherStudent.teacher_id == teacher_id)
            .order_by(TeacherStudent.created_at, TeacherStudent.student_id)
        )
        return StudentList(students=[_view(row) for row in rows])


@router.post("", response_model=Student, status_code=201)
def add_student(
    body: AddStudentRequest,
    request: Request,
    origin: str | None = Header(default=None),
    csrf_token: str | None = Header(default=None, alias="X-CSRF-Token"),
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> Student:
    code = normalize_code(body.code)
    try:
        with db.begin():
            teacher_id = mutation_user_id(db, request, settings, now, origin, csrf_token)
            require_teacher(db, teacher_id, lock=True)
            # A string that cannot be a code never reaches the database.
            well_formed = len(code) == CODE_LENGTH and set(code) <= set(CODE_ALPHABET)
            student_id = find_user_id(db, "code", code) if well_formed else None
            if student_id is None:
                raise _not_found()
            if student_id == teacher_id:
                raise ApiError(422, "own_code", "This is your own code")
            count = db.scalar(
                select(func.count())
                .select_from(TeacherStudent)
                .where(TeacherStudent.teacher_id == teacher_id)
            )
            assert count is not None
            if count >= MAX_STUDENTS:
                raise ApiError(409, "students_limit_reached", "The student limit is reached")
            row = TeacherStudent(
                teacher_id=teacher_id,
                student_id=student_id,
                display_name=body.display_name,
                created_at=now,
            )
            db.add(row)
            db.flush()
            return _view(row)
    except IntegrityError as exc:
        constraint = getattr(getattr(exc.orig, "diag", None), "constraint_name", None)
        if constraint != "pk_teacher_students":
            raise
        raise ApiError(409, "student_already_added", "The student is already added") from exc


@router.patch("/{student_id}", response_model=Student)
def rename_student(
    student_id: UUID,
    body: RenameStudentRequest,
    request: Request,
    origin: str | None = Header(default=None),
    csrf_token: str | None = Header(default=None, alias="X-CSRF-Token"),
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> Student:
    with db.begin():
        teacher_id = mutation_user_id(db, request, settings, now, origin, csrf_token)
        require_teacher(db, teacher_id)
        row = _own_student(db, teacher_id, student_id)
        row.display_name = body.display_name
        return _view(row)


@router.delete("/{student_id}", status_code=204)
def remove_student(
    student_id: UUID,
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
        db.delete(_own_student(db, teacher_id, student_id))
