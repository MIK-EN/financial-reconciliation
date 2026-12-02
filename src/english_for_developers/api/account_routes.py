"""Private account statistics and persisted trainer attempts."""

from datetime import UTC, date, datetime, timedelta
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Header, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import Date, Select, cast, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from english_for_developers.accounts.activity import current_streak
from english_for_developers.accounts.sessions import hash_session_token
from english_for_developers.api.browser_routes import (
    _require_allowed_origin,
    _require_matching_csrf,
)
from english_for_developers.api.dependencies import get_db, get_now, get_settings
from english_for_developers.api.errors import ApiError
from english_for_developers.settings import Settings
from english_for_developers.storage.models import (
    ActivityEvent,
    BrowserSession,
    OnboardingRun,
    TrainerBundle,
    User,
)
from english_for_developers.trainer.content import TrainerContent

router = APIRouter(prefix="/api/v1/account", tags=["account"])


class ActivityDay(BaseModel):
    date: date
    count: int


class AccountStats(BaseModel):
    timezone: str = "UTC"
    selected_level: str | None
    trainer_solved: int
    trainer_correct: int
    active_days: int
    current_streak: int
    days: list[ActivityDay]


class TrainerAnswerRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    attempt_id: UUID
    content_version: str = Field(min_length=1, max_length=64)
    exercise_id: str = Field(min_length=1, max_length=128)
    option_id: str = Field(min_length=1, max_length=128)


def require_account(
    request: Request, db: Session, settings: Settings, now: datetime, *, lock: bool = False
) -> BrowserSession:
    token = request.cookies.get(settings.auth_cookie_name)
    statement = select(BrowserSession).where(
        BrowserSession.token_hash
        == (hash_session_token(token) if token and token.isascii() else None),
        BrowserSession.kind == "authenticated",
        BrowserSession.revoked_at.is_(None),
    )
    if lock:
        statement = statement.with_for_update().execution_options(populate_existing=True)
    auth = db.scalar(statement)
    checked_at = datetime.now(UTC) if lock else now
    if auth is None or auth.user_id is None or auth.expires_at <= checked_at:
        raise ApiError(401, "authentication_required", "Authentication is required")
    return auth


def latest_answers(user_id: UUID) -> Select[ActivityEvent]:
    return (
        select(ActivityEvent)
        .where(ActivityEvent.user_id == user_id, ActivityEvent.kind == "trainer")
        .distinct(ActivityEvent.content_version, ActivityEvent.exercise_id)
        .order_by(
            ActivityEvent.content_version,
            ActivityEvent.exercise_id,
            ActivityEvent.created_at.desc(),
            ActivityEvent.id.desc(),
        )
    )


@router.get("/stats", response_model=AccountStats)
def get_stats(
    request: Request,
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> AccountStats:
    auth = require_account(request, db, settings, now)
    assert auth.user_id is not None
    day = cast(func.timezone("UTC", ActivityEvent.created_at), Date)
    rows = db.execute(
        select(day, func.count())
        .where(ActivityEvent.user_id == auth.user_id, ActivityEvent.created_at <= now)
        .group_by(day)
    ).all()
    counts = {d: count for d, count in rows}
    today = now.astimezone(UTC).date()
    latest = latest_answers(auth.user_id).subquery()
    solved, correct = db.execute(
        select(func.count(), func.count().filter(latest.c.correct.is_(True))).select_from(latest)
    ).one()
    level = db.scalar(
        select(OnboardingRun.selected_level)
        .join(User, User.current_run_id == OnboardingRun.id)
        .where(User.id == auth.user_id, OnboardingRun.user_id == auth.user_id)
    )
    return AccountStats(
        selected_level=level,
        trainer_solved=solved,
        trainer_correct=correct,
        active_days=len(counts),
        current_streak=current_streak(set(counts), today),
        days=[
            ActivityDay(
                date=today - timedelta(days=offset),
                count=counts.get(today - timedelta(days=offset), 0),
            )
            for offset in range(181, -1, -1)
        ],
    )


@router.get("/trainer", response_model=dict[str, str])
def get_trainer_progress(
    request: Request,
    content_version: str,
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> dict[str, str]:
    auth = require_account(request, db, settings, now)
    assert auth.user_id is not None
    return {
        event.exercise_id: event.option_id
        for event in db.scalars(
            latest_answers(auth.user_id).where(ActivityEvent.content_version == content_version)
        )
        if event.exercise_id is not None and event.option_id is not None
    }


@router.post("/trainer/answers", status_code=204)
def save_trainer_answer(
    body: TrainerAnswerRequest,
    request: Request,
    origin: str | None = Header(default=None),
    csrf_token: str | None = Header(default=None, alias="X-CSRF-Token"),
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> None:
    _require_allowed_origin(origin, settings.expected_origin)
    with db.begin():
        auth = require_account(request, db, settings, now, lock=True)
        _require_matching_csrf(csrf_token, auth.csrf_secret)
        bundle = db.get(TrainerBundle, body.content_version)
        if bundle is None:
            raise ApiError(422, "invalid_answer", "Unknown content version")
        content = TrainerContent.model_validate(bundle.content_json)
        exercise = next(
            (e for t in content.topics for e in t.exercises if e.id == body.exercise_id), None
        )
        if exercise is None or body.option_id not in {o.id for o in exercise.options}:
            raise ApiError(422, "invalid_answer", "Unknown exercise or option")
        now = datetime.now(UTC)
        db.execute(
            insert(ActivityEvent)
            .values(
                id=uuid4(),
                user_id=auth.user_id,
                kind="trainer",
                source_id=body.attempt_id,
                created_at=now,
                content_version=body.content_version,
                exercise_id=body.exercise_id,
                option_id=body.option_id,
                correct=body.option_id == exercise.correct_option_id,
            )
            .on_conflict_do_nothing(index_elements=["user_id", "kind", "source_id"])
        )
        event = db.scalar(
            select(ActivityEvent).where(
                ActivityEvent.user_id == auth.user_id,
                ActivityEvent.kind == "trainer",
                ActivityEvent.source_id == body.attempt_id,
            )
        )
        assert event is not None
        if (event.content_version, event.exercise_id, event.option_id) != (
            body.content_version,
            body.exercise_id,
            body.option_id,
        ):
            raise ApiError(409, "answer_conflict", "Attempt already contains another answer")
