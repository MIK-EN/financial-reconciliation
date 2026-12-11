"""Server-owned textbook review and per-student unit release rules."""

from datetime import date, datetime, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from english_for_developers.storage.models import TextbookProgress, TextbookRelease, User
from english_for_developers.textbook.catalog import Card, cards_by_id, lessons

COURSE_TIMEZONE = ZoneInfo("Europe/Moscow")
MAX_UNIT = max(lesson.unit for lesson in lessons())


class StaleRelease(Exception):
    """The teacher's view no longer reflects the student's current unit."""


def _lock_user(db: Session, user_id: UUID) -> None:
    if db.scalar(select(User.id).where(User.id == user_id).with_for_update()) is None:
        raise ValueError("Student not found")


def _releases(db: Session, user_id: UUID) -> set[int]:
    return set(
        db.scalars(select(TextbookRelease.unit_number).where(TextbookRelease.user_id == user_id))
    )


def _progress(db: Session, user_id: UUID) -> dict[str, TextbookProgress]:
    return {
        item.card_id: item
        for item in db.scalars(select(TextbookProgress).where(TextbookProgress.user_id == user_id))
    }


def _ensure_first_release(db: Session, user_id: UUID, now: datetime) -> None:
    if not _releases(db, user_id):
        db.add(TextbookRelease(user_id=user_id, unit_number=1, released_at=now))
        db.flush()


def release_next(db: Session, user_id: UUID, now: datetime) -> int | None:
    """Release the next unit for one student; caller holds that student's row lock."""
    _ensure_first_release(db, user_id, now)
    highest = max(_releases(db, user_id))
    if highest >= MAX_UNIT:
        return None
    next_unit = highest + 1
    db.add(TextbookRelease(user_id=user_id, unit_number=next_unit, released_at=now))
    db.flush()
    return next_unit


def teacher_release_next(
    db: Session, user_id: UUID, expected_current_unit: int, now: datetime
) -> int | None:
    _lock_user(db, user_id)
    _ensure_first_release(db, user_id, now)
    if max(_releases(db, user_id)) != expected_current_unit:
        raise StaleRelease
    return release_next(db, user_id, now)


def ready_for_next_unit(
    cards: list[Card], progress: dict[str, TextbookProgress], tomorrow: date
) -> bool:
    return (
        bool(cards)
        and all(card.id in progress for card in cards)
        and all(progress[card.id].due_on >= tomorrow for card in cards)
        and sum(progress[card.id].due_on == tomorrow for card in cards) <= 5
    )


def _maybe_release_next(db: Session, user_id: UUID, now: datetime) -> None:
    released_units = _releases(db, user_id)
    current_unit = max(released_units)
    if current_unit >= MAX_UNIT:
        return
    released_cards = [
        card for lesson in lessons() if lesson.unit in released_units for card in lesson.cards
    ]
    progress = _progress(db, user_id)
    tomorrow = now.astimezone(COURSE_TIMEZONE).date() + timedelta(days=1)
    if ready_for_next_unit(released_cards, progress, tomorrow):
        release_next(db, user_id, now)


def state(db: Session, user_id: UUID, now: datetime) -> dict[str, object]:
    _lock_user(db, user_id)
    _ensure_first_release(db, user_id, now)
    released = _releases(db, user_id)
    progress = _progress(db, user_id)
    today = now.astimezone(COURSE_TIMEZONE).date()
    return {
        "units": [
            {
                "number": unit,
                "released": unit in released,
                "total": sum(len(lesson.cards) for lesson in lessons() if lesson.unit == unit),
                "seen": sum(
                    card.id in progress
                    for lesson in lessons()
                    if lesson.unit == unit
                    for card in lesson.cards
                ),
            }
            for unit in range(1, MAX_UNIT + 1)
        ],
        "queue": [
            {
                "id": card.id,
                "lesson_id": lesson.id,
                "prompt": card.prompt,
                "answer": card.answer,
                "seen_count": progress[card.id].seen_count if card.id in progress else 0,
            }
            for lesson in lessons()
            if lesson.unit in released
            for card in lesson.cards
            if card.id not in progress or progress[card.id].due_on <= today
        ],
        "next_due_on": min(
            (item.due_on.isoformat() for item in progress.values() if item.due_on > today),
            default=None,
        ),
    }


def grade(
    db: Session,
    user_id: UUID,
    card_id: str,
    expected_seen_count: int,
    known: bool,
    now: datetime,
) -> bool:
    """Apply one review under a user lock. Return false for a stale request."""
    _lock_user(db, user_id)
    _ensure_first_release(db, user_id, now)
    card = cards_by_id().get(card_id)
    lesson_unit = (
        next((lesson.unit for lesson in lessons() if lesson.id == card.lesson_id), None)
        if card
        else None
    )
    if card is None or lesson_unit not in _releases(db, user_id):
        raise ValueError("Card is unavailable")
    progress = db.get(TextbookProgress, (user_id, card_id))
    seen_count = progress.seen_count if progress else 0
    if seen_count != expected_seen_count:
        return False
    today = now.astimezone(COURSE_TIMEZONE).date()
    if progress is not None and progress.due_on > today:
        raise ValueError("Card is not due")
    interval = 1 if not known or progress is None else min(progress.interval_days * 2 + 1, 60)
    if progress is None:
        progress = TextbookProgress(
            user_id=user_id,
            card_id=card_id,
            seen_count=1,
            interval_days=interval,
            due_on=today + timedelta(days=interval),
            updated_at=now,
        )
        db.add(progress)
    else:
        progress.seen_count += 1
        progress.interval_days = interval
        progress.due_on = today + timedelta(days=interval)
        progress.updated_at = now
    db.flush()
    _maybe_release_next(db, user_id, now)
    return True
