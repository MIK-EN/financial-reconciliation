"""Статьи читателя, личный банк слов и повторение по SM-2.

Все функции работают в транзакции вызывающего и не делают commit. Чужой или
отсутствующий ресурс — `NotFound` (API отвечает 404, не выдавая, что он есть).
"""

from __future__ import annotations

import hashlib
import math
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal
from enum import IntEnum
from uuid import UUID, uuid4

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session, defer

from english_for_developers.storage.models import Document, User, UserWord, WordOccurrence

MAX_DOCUMENTS = 100
MAX_TEXT_BYTES = 256 * 1024
MIN_EASE = Decimal("1.30")
MAX_EASE = Decimal("3.50")
MAX_INTERVAL_DAYS = 36500
MAX_LEMMA_LENGTH = 64
MAX_URL_LENGTH = 2048
MAX_PARAGRAPH = 100_000
START_EASE = Decimal("2.50")


class NotFound(Exception):
    """Ресурс не существует или принадлежит другому пользователю."""


class DocumentLimit(Exception):
    """У пользователя уже MAX_DOCUMENTS статей."""


class StaleReview(Exception):
    """Слово уже оценили: `expected_review_count` устарел."""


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


def _lock_user(db: Session, user_id: UUID) -> None:
    if db.scalar(select(User.id).where(User.id == user_id).with_for_update()) is None:
        raise NotFound


def text_sha256(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def save_document(
    db: Session,
    user_id: UUID,
    *,
    title: str,
    text: str,
    source_url: str | None,
    word_count: int,
    now: datetime,
) -> Document:
    """Upsert по (user_id, sha256 текста); 101-я статья — `DocumentLimit`."""
    if not text.strip() or len(text.encode()) > MAX_TEXT_BYTES:
        raise ValueError("text is empty or too large")
    if word_count < 0 or (source_url is not None and len(source_url) > MAX_URL_LENGTH):
        raise ValueError("invalid word_count or source_url")
    _lock_user(db, user_id)
    digest = text_sha256(text)
    existing = db.scalar(
        select(Document).where(Document.user_id == user_id, Document.text_sha256 == digest)
    )
    if existing is not None:
        return existing
    count = db.scalar(select(func.count()).select_from(Document).where(Document.user_id == user_id))
    if (count or 0) >= MAX_DOCUMENTS:
        raise DocumentLimit
    document = Document(
        id=uuid4(),
        user_id=user_id,
        title=title.strip()[:300] or "Без названия",
        source_url=source_url,
        text_sha256=digest,
        text=text,
        word_count=word_count,
        last_paragraph=0,
        created_at=now,
    )
    db.add(document)
    db.flush()
    return document


def get_document(db: Session, user_id: UUID, document_id: UUID) -> Document:
    document = db.scalar(
        select(Document).where(Document.id == document_id, Document.user_id == user_id)
    )
    if document is None:
        raise NotFound
    return document


def list_documents(db: Session, user_id: UUID) -> list[Document]:
    return list(
        db.scalars(
            select(Document)
            .options(defer(Document.text))
            .where(Document.user_id == user_id)
            .order_by(Document.created_at.desc())
        )
    )


def set_last_paragraph(db: Session, user_id: UUID, document_id: UUID, paragraph: int) -> None:
    get_document(db, user_id, document_id).last_paragraph = min(max(0, paragraph), MAX_PARAGRAPH)


def delete_document(db: Session, user_id: UUID, document_id: UUID) -> None:
    """Слова остаются: у их встреч `document_id` станет NULL."""
    _lock_user(db, user_id)
    db.delete(get_document(db, user_id, document_id))
    db.flush()


def save_word(
    db: Session,
    user_id: UUID,
    *,
    lemma: str,
    translation: str,
    sentence: str,
    document_id: UUID | None,
    now: datetime,
) -> UserWord:
    """Слово и встреча — в одной транзакции; повторное сохранение лишь правит перевод."""
    lemma = lemma.strip().lower()
    translation = translation.strip()
    if not lemma or not translation or len(lemma) > MAX_LEMMA_LENGTH:
        raise ValueError("lemma and translation are required, lemma up to 64 characters")
    _lock_user(db, user_id)
    if document_id is not None:
        get_document(db, user_id, document_id)
    db.execute(
        pg_insert(UserWord)
        .values(
            id=uuid4(),
            user_id=user_id,
            lemma=lemma,
            translation=translation[:200],
            ease=START_EASE,
            interval_days=0,
            repetitions=0,
            review_count=0,
            due_at=now,
            created_at=now,
            updated_at=now,
        )
        .on_conflict_do_update(
            constraint="uq_user_words_user_lemma",
            set_={"translation": translation[:200], "updated_at": now},
        )
    )
    word = db.scalars(
        select(UserWord)
        .where(UserWord.user_id == user_id, UserWord.lemma == lemma)
        .execution_options(populate_existing=True)
    ).one()
    sentence = sentence.strip()
    if sentence and not _has_occurrence(db, word.id, document_id):
        db.add(
            WordOccurrence(
                id=uuid4(),
                word_id=word.id,
                user_id=user_id,
                document_id=document_id,
                sentence=sentence[:500],
                created_at=now,
            )
        )
        db.flush()
    return word


def _has_occurrence(db: Session, word_id: UUID, document_id: UUID | None) -> bool:
    """Уникальность (word_id, document_id) не ловит NULL; под `_lock_user` проверка безопасна."""
    column = WordOccurrence.document_id
    condition = column.is_(None) if document_id is None else column == document_id
    return (
        db.scalar(select(WordOccurrence.id).where(WordOccurrence.word_id == word_id, condition))
        is not None
    )


def list_words(
    db: Session,
    user_id: UUID,
    *,
    due_before: datetime | None = None,
    document_id: UUID | None = None,
) -> list[UserWord]:
    query = select(UserWord).where(UserWord.user_id == user_id)
    if due_before is not None:
        query = query.where(UserWord.due_at <= due_before)
    if document_id is not None:
        query = query.where(
            UserWord.id.in_(
                select(WordOccurrence.word_id).where(WordOccurrence.document_id == document_id)
            )
        )
    return list(db.scalars(query.order_by(UserWord.due_at, UserWord.lemma)))


def saved_lemmas(db: Session, user_id: UUID) -> list[str]:
    return list(
        db.scalars(
            select(UserWord.lemma).where(UserWord.user_id == user_id).order_by(UserWord.lemma)
        )
    )


def latest_occurrences(
    db: Session, user_id: UUID, word_ids: list[UUID], document_id: UUID | None = None
) -> dict[UUID, tuple[str, UUID | None, str | None]]:
    """Последняя встреча каждого слова: (предложение, id статьи, название статьи)."""
    if not word_ids:
        return {}
    query = (
        select(
            WordOccurrence.word_id,
            WordOccurrence.sentence,
            WordOccurrence.document_id,
            Document.title,
        )
        .outerjoin(Document, Document.id == WordOccurrence.document_id)
        .where(WordOccurrence.user_id == user_id, WordOccurrence.word_id.in_(word_ids))
        .order_by(
            WordOccurrence.word_id, WordOccurrence.created_at.desc(), WordOccurrence.id.desc()
        )
    )
    if document_id is not None:
        query = query.where(WordOccurrence.document_id == document_id)
    query = query.ext(distinct_on(WordOccurrence.word_id))
    return {row[0]: (row[1], row[2], row[3]) for row in db.execute(query)}


def _owned_word(db: Session, user_id: UUID, word_id: UUID, *, lock: bool = False) -> UserWord:
    query = select(UserWord).where(UserWord.id == word_id, UserWord.user_id == user_id)
    word = db.scalar(query.with_for_update() if lock else query)
    if word is None:
        raise NotFound
    return word


def review_word(
    db: Session,
    user_id: UUID,
    word_id: UUID,
    rating: Rating,
    expected_review_count: int,
    now: datetime,
) -> UserWord:
    """Оценка под блокировкой строки; устаревший `review_count` — `StaleReview`."""
    word = _owned_word(db, user_id, word_id, lock=True)
    if word.review_count != expected_review_count:
        raise StaleReview
    card, due = schedule(Card(word.ease, word.interval_days, word.repetitions), rating, now)
    word.ease, word.interval_days, word.repetitions = (
        card.ease,
        card.interval_days,
        card.repetitions,
    )
    word.due_at = due
    word.review_count += 1
    word.updated_at = now
    return word


def update_translation(
    db: Session, user_id: UUID, word_id: UUID, translation: str, now: datetime
) -> UserWord:
    translation = translation.strip()
    if not translation:
        raise ValueError("translation is required")
    word = _owned_word(db, user_id, word_id)
    word.translation = translation[:200]
    word.updated_at = now
    return word


def delete_word(db: Session, user_id: UUID, word_id: UUID) -> None:
    _owned_word(db, user_id, word_id)
    db.execute(delete(UserWord).where(UserWord.id == word_id))
