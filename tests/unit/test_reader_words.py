from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest

from english_for_developers.reader.words import Card, Rating, schedule

NOW = datetime(2026, 12, 16, 12, 0, tzinfo=UTC)
NEW = Card(Decimal("2.50"), 0, 0)


@pytest.mark.parametrize(("rating", "days"), [(Rating.HARD, 1), (Rating.GOOD, 3), (Rating.EASY, 6)])
def test_first_review_uses_fixed_intervals(rating: Rating, days: int) -> None:
    card, due = schedule(NEW, rating, NOW)
    assert (card.interval_days, card.repetitions) == (days, 1)
    assert due == NOW + timedelta(days=days)


def test_again_resets_progress_and_lowers_ease() -> None:
    card, due = schedule(Card(Decimal("2.50"), 10, 4), Rating.AGAIN, NOW)
    assert card == Card(Decimal("2.30"), 0, 0)
    assert due == NOW + timedelta(minutes=1)


@pytest.mark.parametrize(
    ("rating", "ease", "days"),
    [
        (Rating.HARD, Decimal("2.35"), 12),
        (Rating.GOOD, Decimal("2.50"), 25),
        (Rating.EASY, Decimal("2.65"), 33),
    ],
)
def test_later_review_scales_interval(rating: Rating, ease: Decimal, days: int) -> None:
    card, due = schedule(Card(Decimal("2.50"), 10, 2), rating, NOW)
    assert (card.ease, card.interval_days, card.repetitions) == (ease, days, 3)
    assert due == NOW + timedelta(days=days)


def test_ease_never_drops_below_minimum_and_interval_always_grows() -> None:
    low = Card(Decimal("1.30"), 1, 1)
    assert schedule(low, Rating.AGAIN, NOW)[0].ease == Decimal("1.30")
    assert schedule(low, Rating.HARD, NOW)[0].ease == Decimal("1.30")
    assert schedule(low, Rating.GOOD, NOW)[0].interval_days == 2


def test_interval_and_ease_are_capped_after_many_easy_reviews() -> None:
    card = NEW
    for _ in range(40):
        card, due = schedule(card, Rating.EASY, NOW)
    assert card.interval_days == 36500
    assert card.ease == Decimal("3.50")
    assert due == NOW + timedelta(days=36500)


def test_schedule_accepts_plain_int_rating() -> None:
    assert schedule(Card(Decimal("2.50"), 10, 2), 2, NOW)[0].interval_days == 12  # type: ignore[arg-type]
