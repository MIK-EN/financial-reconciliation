"""Activity is committed with the operation; retries keep the original event."""

from datetime import date, datetime, timedelta
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from english_for_developers.storage.models import ActivityEvent, OnboardingStep


def record_event(db: Session, user_id: UUID, kind: str, source_id: UUID, now: datetime) -> None:
    db.execute(
        insert(ActivityEvent)
        .values(id=uuid4(), user_id=user_id, kind=kind, source_id=source_id, created_at=now)
        .on_conflict_do_nothing(index_elements=["user_id", "kind", "source_id"])
    )


def record_claimed_steps(db: Session, user_id: UUID, run_id: UUID) -> None:
    for step in db.scalars(select(OnboardingStep).where(OnboardingStep.run_id == run_id)):
        if step.answered_at is not None:
            record_event(db, user_id, "onboarding", step.id, step.answered_at)


def current_streak(days: set[date], today: date) -> int:
    # Yesterday's series remains current until the end of today.
    cursor = today if today in days else today - timedelta(days=1)
    count = 0
    while cursor in days:
        count += 1
        cursor -= timedelta(days=1)
    return count
