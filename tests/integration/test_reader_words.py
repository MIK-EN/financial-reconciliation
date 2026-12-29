import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from english_for_developers.reader import words
from english_for_developers.reader.sm2 import Rating
from english_for_developers.reader.words import NotFound, StaleReview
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


def test_word_without_document_keeps_single_occurrence(db_session) -> None:
    user = _user(db_session)
    for _ in range(3):
        _save(db_session, user)
    assert db_session.scalar(select(func.count()).select_from(WordOccurrence)) == 1


def test_again_rating_and_last_paragraph_and_listing(db_session) -> None:
    user = _user(db_session)
    document = _document(db_session, user)
    word = _save(db_session, user, document)
    words.review_word(db_session, user.id, word.id, Rating.GOOD, 0, NOW)
    again = words.review_word(db_session, user.id, word.id, Rating.AGAIN, 1, NOW)
    assert (again.repetitions, again.interval_days, again.due_at) == (
        0,
        0,
        NOW + timedelta(minutes=1),
    )
    words.set_last_paragraph(db_session, user.id, document.id, 10**12)
    assert words.get_document(db_session, user.id, document.id).last_paragraph == 100_000
    assert [d.id for d in words.list_documents(db_session, user.id)] == [document.id]


def test_invalid_input_is_rejected(db_session) -> None:
    user = _user(db_session)
    with pytest.raises(ValueError):
        _save(db_session, user, lemma="a" * 65)
    with pytest.raises(ValueError):
        words.save_document(
            db_session, user.id, title="T", text="  ", source_url=None, word_count=1, now=NOW
        )
    with pytest.raises(ValueError):
        words.save_document(
            db_session, user.id, title="T", text="x", source_url=None, word_count=-1, now=NOW
        )


def test_foreign_document_cannot_be_deleted(db_session) -> None:
    owner, stranger = _user(db_session), _user(db_session)
    document = _document(db_session, owner)
    with pytest.raises(NotFound):
        words.delete_document(db_session, stranger.id, document.id)


def _committed_user(engine) -> tuple:
    user_id = uuid4()
    with Session(engine) as db:
        db.add(User(id=user_id, username=None, password_hash=None, created_at=NOW))
        db.commit()
    return user_id


def test_concurrent_double_review_applies_once(test_engine) -> None:
    user_id = _committed_user(test_engine)
    with Session(test_engine) as db:
        word_id = words.save_word(
            db, user_id, lemma="deploy", translation="а", sentence="", document_id=None, now=NOW
        ).id
        db.commit()
    first = Session(test_engine)
    words.review_word(first, user_id, word_id, Rating.GOOD, 0, NOW)  # держит блокировку строки

    def second() -> str:
        with Session(test_engine) as db:
            try:
                words.review_word(db, user_id, word_id, Rating.GOOD, 0, NOW)
                db.commit()
                return "ok"
            except StaleReview:
                db.rollback()
                return "stale"

    with ThreadPoolExecutor(1) as pool:
        future = pool.submit(second)
        time.sleep(0.5)
        assert not future.done()  # ждёт блокировку, а не читает старое значение
        first.commit()
        assert future.result(timeout=5) == "stale"
    first.close()
    with Session(test_engine) as db:
        assert words.list_words(db, user_id)[0].review_count == 1


def test_concurrent_double_save_creates_one_word_and_occurrence(test_engine) -> None:
    user_id = _committed_user(test_engine)
    barrier = threading.Barrier(2)

    def save() -> None:
        with Session(test_engine) as db:
            barrier.wait()
            words.save_word(
                db,
                user_id,
                lemma="deploy",
                translation="а",
                sentence="s",
                document_id=None,
                now=NOW,
            )
            db.commit()

    with ThreadPoolExecutor(2) as pool:
        list(pool.map(lambda _: save(), range(2)))
    with Session(test_engine) as db:
        assert len(words.list_words(db, user_id)) == 1
        assert db.scalar(select(func.count()).select_from(WordOccurrence)) == 1
