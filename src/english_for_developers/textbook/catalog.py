"""Read the validated, packaged Anki snapshot."""

import json
from dataclasses import dataclass
from functools import lru_cache
from importlib.resources import files


@dataclass(frozen=True)
class Card:
    id: str
    lesson_id: str
    prompt: str
    answer: str


@dataclass(frozen=True)
class Lesson:
    id: str
    unit: int
    cards: tuple[Card, ...]


@lru_cache(maxsize=1)
def lessons() -> tuple[Lesson, ...]:
    path = files("english_for_developers.textbook").joinpath("speakout_b1.json")
    raw = json.loads(path.read_text(encoding="utf-8"))
    result = []
    for item in raw["lessons"]:
        lesson_id = item["id"]
        cards = tuple(
            Card(id=card["id"], lesson_id=lesson_id, prompt=card["prompt"], answer=card["answer"])
            for card in item["cards"]
        )
        result.append(Lesson(id=lesson_id, unit=item["unit"], cards=cards))
    return tuple(result)


@lru_cache(maxsize=1)
def cards_by_id() -> dict[str, Card]:
    return {card.id: card for lesson in lessons() for card in lesson.cards}
