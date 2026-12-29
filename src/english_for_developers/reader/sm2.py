"""Расписание повторений SM-2: чистые функции без базы."""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal
from enum import IntEnum

MIN_EASE = Decimal("1.30")
MAX_EASE = Decimal("3.50")
MAX_INTERVAL_DAYS = 36500


class Rating(IntEnum):
    AGAIN = 1
    HARD = 2
    GOOD = 3
    EASY = 4


@dataclass(frozen=True, slots=True)
class Card:
    ease: Decimal
    interval_days: int
    repetitions: int


_FIRST_INTERVAL = {Rating.HARD: 1, Rating.GOOD: 3, Rating.EASY: 6}
_RETRY_DELAY = timedelta(minutes=1)


def _half_up(value: float) -> int:
    return math.floor(value + 0.5)


def schedule(card: Card, rating: Rating, now: datetime) -> tuple[Card, datetime]:
    """Чистый SM-2: новая карточка и срок следующего показа. Первые интервалы 1/3/6 дней.

    Интервал ограничен 100 годами, ease — диапазоном 1.30–3.50.
    """
    rating = Rating(rating)
    if rating is Rating.AGAIN:
        ease = max(MIN_EASE, card.ease - Decimal("0.20"))
        return Card(ease, 0, 0), now + _RETRY_DELAY
    if card.repetitions == 0:
        days = _FIRST_INTERVAL[rating]
        ease = card.ease
    elif rating is Rating.HARD:
        days = max(card.interval_days + 1, _half_up(card.interval_days * 1.2))
        ease = card.ease - Decimal("0.15")
    elif rating is Rating.GOOD:
        days = max(card.interval_days + 1, _half_up(card.interval_days * float(card.ease)))
        ease = card.ease
    else:
        days = max(card.interval_days + 1, _half_up(card.interval_days * float(card.ease) * 1.3))
        ease = card.ease + Decimal("0.15")
    ease = min(MAX_EASE, max(MIN_EASE, ease))
    days = min(days, MAX_INTERVAL_DAYS)
    return Card(ease, days, card.repetitions + 1), now + timedelta(days=days)
