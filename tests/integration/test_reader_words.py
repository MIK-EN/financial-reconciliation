from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import func, select

from english_for_developers.reader import words
from english_for_developers.reader.words import NotFound, Rating, StaleReview
from english_for_developers.storage.models import User, WordOccurrence

NOW = datetime(2026, 12, 16, 12, 0, tzinfo=UTC)


def _user(db) -> User:
    user = User(id=uuid4(), username=None, password_hash=None, created_at=NOW)
    db.add(user)
    db.flush()
    return user


def _document(db, user, text="Deploy the branch."):
    return words.save_document(
        db, user.id, title="T", text=text, source_url=None, word_count=3, now=NOW
    )


def _save(db, user, document=None, lemma="deploy", translation="развернуть"):
    return words.save_word(
        db,
        user.id,
        lemma=lemma,
        translation=translation,
        sentence="We deploy daily.",
        document_id=document.id if document else None,
        now=NOW,
    )


def test_document_upsert_by_text_hash_and_limit(db_session, monkeypatch) -> None:
    user = _user(db_session)
    first = _document(db_session, user)
    assert _document(db_session, user).id == first.id
    monkeypatch.setattr(words, "MAX_DOCUMENTS", 2)
    _document(db_session, user, "Second text.")
    with pytest.raises(words.DocumentLimit):
        _document(db_session, user, "Third text.")
    assert _document(db_session, user).id == first.id  # повтор существующей — не лимит


def test_document_size_limit(db_session) -> None:
    user = _user(db_session)
    with pytest.raises(ValueError):
        _document(db_session, user, "a" * (words.MAX_TEXT_BYTES + 1))


def test_save_word_twice_keeps_one_row_and_one_occurrence(db_session) -> None:
    user = _user(db_session)
    document = _document(db_session, user)
    first = _save(db_session, user, document)
    again = _save(db_session, user, document, translation="выкатить")
    assert again.id == first.id and again.translation == "выкатить"
    assert db_session.scalar(select(func.count()).select_from(WordOccurrence)) == 1


def test_foreign_document_and_word_are_not_found(db_session) -> None:
    owner, stranger = _user(db_session), _user(db_session)
    document = _document(db_session, owner)
    word = _save(db_session, owner, document)
    with pytest.raises(NotFound):
        _save(db_session, stranger, document)
    with pytest.raises(NotFound):
        words.get_document(db_session, stranger.id, document.id)
    with pytest.raises(NotFound):
        words.review_word(db_session, stranger.id, word.id, Rating.GOOD, 0, NOW)
    with pytest.raises(NotFound):
        words.delete_word(db_session, stranger.id, word.id)


def test_deleting_document_keeps_words(db_session) -> None:
    user = _user(db_session)
    document = _document(db_session, user)
    word = _save(db_session, user, document)
    words.delete_document(db_session, user.id, document.id)
    db_session.expire_all()
    assert [w.id for w in words.list_words(db_session, user.id)] == [word.id]
    occurrence = db_session.scalars(select(WordOccurrence)).one()
    assert occurrence.document_id is None


def test_review_double_submit_is_stale(db_session) -> None:
    user = _user(db_session)
    word = _save(db_session, user)
    reviewed = words.review_word(db_session, user.id, word.id, Rating.GOOD, 0, NOW)
    assert (reviewed.review_count, reviewed.interval_days) == (1, 3)
    assert reviewed.due_at == NOW + timedelta(days=3)
    with pytest.raises(StaleReview):
        words.review_word(db_session, user.id, word.id, Rating.GOOD, 0, NOW)


def test_list_words_filters_due_and_document(db_session) -> None:
    user = _user(db_session)
    document = _document(db_session, user)
    a = _save(db_session, user, document, "alpha", "а")
    _save(db_session, user, None, "beta", "б")
    words.review_word(db_session, user.id, a.id, Rating.EASY, 0, NOW)
    assert [w.lemma for w in words.list_words(db_session, user.id, due_before=NOW)] == ["beta"]
    assert [w.lemma for w in words.list_words(db_session, user.id, document_id=document.id)] == [
        "alpha"
    ]


def test_update_and_delete_word(db_session) -> None:
    user = _user(db_session)
    word = _save(db_session, user)
    words.update_translation(db_session, user.id, word.id, " запустить ", NOW)
    assert word.translation == "запустить"
    words.delete_word(db_session, user.id, word.id)
    assert words.list_words(db_session, user.id) == []
