import json
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from uuid import uuid4

from english_for_developers.storage.models import TextbookProgress
from english_for_developers.textbook.catalog import cards_by_id, lessons
from english_for_developers.textbook.importer import import_directory
from english_for_developers.textbook.study import ready_for_next_unit


def test_packaged_catalog_has_stable_distinct_cards() -> None:
    all_lessons = lessons()
    cards = cards_by_id()
    assert len(all_lessons) == 39
    assert len(cards) == 1064
    assert sum(len(lesson.cards) for lesson in all_lessons if lesson.unit == 1) == 106
    assert all("<" not in card.prompt and "<" not in card.answer for card in cards.values())


def test_import_quoted_multiline_records_without_rendering_html(tmp_path: Path) -> None:
    source = tmp_path / "Speakout B1 Unit 1.1.txt"
    source.write_text(
        "#separator:tab\n#html:true\n"
        '"A _____ word.\nслово"\t"A <b>safe</b> word.<br>слово"\t\n'
        '"A _____ word.\nслово"\t"A <b>safe</b> word.<br>слово"\t\n',
        encoding="utf-8",
    )
    result = import_directory(tmp_path)
    cards = result["lessons"][0]["cards"]
    assert cards[0]["id"] == "1.1-001"
    assert cards[1]["id"] == "1.1-002"
    assert cards[0]["answer"] == "A safe word.\nслово"
    assert "<b>" not in json.dumps(result)


def test_next_unit_requires_all_seen_and_at_most_five_due_tomorrow() -> None:
    unit_cards = [card for lesson in lessons() if lesson.unit == 1 for card in lesson.cards]
    tomorrow = date(2026, 12, 12)
    owner = uuid4()
    progress = {
        card.id: TextbookProgress(
            user_id=owner,
            card_id=card.id,
            seen_count=1,
            interval_days=1,
            due_on=tomorrow + timedelta(days=2),
            updated_at=datetime(2026, 12, 11, tzinfo=UTC),
        )
        for card in unit_cards
    }
    assert not ready_for_next_unit(unit_cards, {}, tomorrow)
    progress.pop(unit_cards[-1].id)
    assert not ready_for_next_unit(unit_cards, progress, tomorrow)
    progress[unit_cards[-1].id] = TextbookProgress(
        user_id=owner,
        card_id=unit_cards[-1].id,
        seen_count=1,
        interval_days=1,
        due_on=tomorrow,
        updated_at=datetime(2026, 12, 11, tzinfo=UTC),
    )
    for card in unit_cards[:5]:
        progress[card.id].due_on = tomorrow
    assert not ready_for_next_unit(unit_cards, progress, tomorrow)
    progress[unit_cards[0].id].due_on = tomorrow + timedelta(days=2)
    assert ready_for_next_unit(unit_cards, progress, tomorrow)
    progress[unit_cards[0].id].due_on = tomorrow - timedelta(days=1)
    assert not ready_for_next_unit(unit_cards, progress, tomorrow)
