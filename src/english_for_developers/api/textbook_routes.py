"""Authenticated textbook review and teacher release endpoints."""

from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from english_for_developers.accounts.sessions import require_csrf_token
from english_for_developers.api.browser_routes import _active_auth_session, _require_allowed_origin
from english_for_developers.api.dependencies import get_db, get_now, get_settings
from english_for_developers.api.errors import ApiError
from english_for_developers.settings import Settings
from english_for_developers.storage.models import TextbookRelease, User
from english_for_developers.textbook.study import StaleRelease, grade, state, teacher_release_next

router = APIRouter(prefix="/api/v1/textbook")


class GradeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    card_id: str = Field(min_length=1, max_length=24)
    expected_seen_count: int = Field(ge=0)
    known: bool


class TeacherReleaseRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    student_id: UUID
    expected_current_unit: int = Field(ge=1, le=10)


def _session(db: Session, request: Request, settings: Settings, now: datetime) -> UUID:
    auth = _active_auth_session(db, request.cookies.get(settings.auth_cookie_name), now)
    if auth is None or auth.user_id is None:
        raise ApiError(401, "authentication_required", "Sign in to study textbook cards")
    return auth.user_id


def _mutation_user(
    db: Session,
    request: Request,
    settings: Settings,
    now: datetime,
    origin: str | None,
    csrf_token: str | None,
) -> UUID:
    _require_allowed_origin(origin, settings.expected_origin)
    user_id = _session(db, request, settings, now)
    auth = _active_auth_session(db, request.cookies.get(settings.auth_cookie_name), now)
    assert auth is not None
    try:
        require_csrf_token(csrf_token, auth.csrf_secret)
    except ValueError as exc:
        raise ApiError(403, "csrf_not_allowed", "CSRF token is invalid") from exc
    return user_id


def _is_teacher(user_id: UUID, settings: Settings) -> bool:
    return bool(settings.teacher_user_id) and str(user_id) == settings.teacher_user_id


@router.get("")
def get_textbook(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> dict[str, object]:
    user_id = _session(db, request, settings, now)
    result = state(db, user_id, now)
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return {**result, "is_teacher": _is_teacher(user_id, settings)}


@router.post("/grades")
def grade_textbook_card(
    body: GradeRequest,
    request: Request,
    response: Response,
    origin: str | None = Header(default=None),
    csrf_token: str | None = Header(default=None, alias="X-CSRF-Token"),
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> dict[str, object]:
    user_id = _mutation_user(db, request, settings, now, origin, csrf_token)
    try:
        applied = grade(db, user_id, body.card_id, body.expected_seen_count, body.known, now)
    except ValueError as exc:
        raise ApiError(404, "card_unavailable", str(exc)) from exc
    result = state(db, user_id, now)
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return {**result, "applied": applied, "is_teacher": _is_teacher(user_id, settings)}


@router.get("/students")
def list_students(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> list[dict[str, object]]:
    user_id = _session(db, request, settings, now)
    if not _is_teacher(user_id, settings):
        raise ApiError(403, "teacher_required", "Teacher access required")
    users = db.scalars(select(User).where(User.id != user_id).order_by(User.created_at)).all()
    releases = db.scalars(select(TextbookRelease)).all()
    highest = {user.id: 1 for user in users}
    for release in releases:
        if release.user_id in highest:
            highest[release.user_id] = max(highest[release.user_id], release.unit_number)
    response.headers["Cache-Control"] = "no-store"
    return [
        {"id": user.id, "username": user.username, "current_unit": highest[user.id]}
        for user in users
    ]


@router.post("/students/release-next")
def release_student_next_unit(
    body: TeacherReleaseRequest,
    request: Request,
    response: Response,
    origin: str | None = Header(default=None),
    csrf_token: str | None = Header(default=None, alias="X-CSRF-Token"),
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> dict[str, int | None]:
    teacher_id = _mutation_user(db, request, settings, now, origin, csrf_token)
    if not _is_teacher(teacher_id, settings):
        raise ApiError(403, "teacher_required", "Teacher access required")
    if body.student_id == teacher_id:
        raise ApiError(400, "invalid_student", "Choose a student")
    try:
        released = teacher_release_next(db, body.student_id, body.expected_current_unit, now)
    except StaleRelease as exc:
        raise ApiError(409, "stale_release", "Refresh the student list") from exc
    except ValueError as exc:
        raise ApiError(404, "student_not_found", str(exc)) from exc
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return {"released_unit": released}
