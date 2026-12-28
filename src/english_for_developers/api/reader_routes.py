"""Reader endpoints: text extraction, dictionary, articles and the personal word bank."""

from datetime import datetime, timedelta
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Path, Request, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.orm import Session

from english_for_developers.api.auth import current_user_id, mutation_user_id
from english_for_developers.api.dependencies import get_db, get_now, get_settings
from english_for_developers.api.errors import ApiError
from english_for_developers.reader import dictionary_cache, fetch, words
from english_for_developers.reader.text import TRUNCATE_BYTES, Token, tokenize
from english_for_developers.settings import Settings
from english_for_developers.storage.models import Document, UserWord

router = APIRouter(prefix="/api/v1/reader")

LEMMA_PATTERN = r"^[A-Za-z]+(?:['-][A-Za-z]+)*$"


class ExtractRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["paste", "url"]
    text: str | None = None
    url: str | None = Field(default=None, max_length=words.MAX_URL_LENGTH)
    title: str | None = Field(default=None, max_length=300)


class DocumentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(default="", max_length=300)
    text: str = Field(min_length=1)
    source_url: str | None = Field(default=None, max_length=words.MAX_URL_LENGTH)

    @field_validator("source_url")
    @classmethod
    def _http_only(cls, value: str | None) -> str | None:
        if value is not None and not value.startswith(("http://", "https://")):
            raise ValueError("source_url must be http or https")
        return value


class PositionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    last_paragraph: int = Field(ge=0, le=words.MAX_PARAGRAPH)


class SaveWordRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    translation: str = Field(min_length=1, max_length=200)
    document_id: UUID | None = None
    sentence: str = Field(default="", max_length=2000)


class TranslationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    translation: str = Field(min_length=1, max_length=200)


class ReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    rating: Literal[1, 2, 3, 4]
    expected_review_count: int = Field(ge=0)


def _token_json(token: Token) -> dict[str, str | None]:
    result: dict[str, str | None] = {"t": token.t, "lemma": token.lemma}
    if token.kind is not None:
        result["kind"] = token.kind
    return result


def _paragraphs_json(paragraphs: list[list[Token]]) -> list[list[dict[str, str | None]]]:
    return [[_token_json(token) for token in paragraph] for paragraph in paragraphs]


def _derive_title(text: str) -> str:
    for line in text.splitlines():
        line = line.strip().lstrip("#").strip()
        if line:
            return line[:80].rstrip()
    return ""


def _document_json(document: Document) -> dict[str, object]:
    return {
        "id": document.id,
        "title": document.title,
        "source_url": document.source_url,
        "text_sha256": document.text_sha256,
        "word_count": document.word_count,
        "last_paragraph": document.last_paragraph,
        "created_at": document.created_at,
    }


def _next_intervals(word: UserWord, now: datetime) -> dict[str, dict[str, int]]:
    """Per rating, the wait the same `schedule()` would give now: `{"minutes": n}` or `{"days": n}`."""
    card = words.Card(word.ease, word.interval_days, word.repetitions)
    result: dict[str, dict[str, int]] = {}
    for rating in words.Rating:
        wait = words.schedule(card, rating, now)[1] - now
        result[str(int(rating))] = (
            {"days": wait.days}
            if wait >= timedelta(days=1)
            else {"minutes": round(wait.total_seconds() / 60)}
        )
    return result


def _word_json(
    word: UserWord,
    now: datetime,
    occurrence: tuple[str, UUID | None, str | None] | None = None,
) -> dict[str, object]:
    result: dict[str, object] = {
        "id": word.id,
        "lemma": word.lemma,
        "translation": word.translation,
        "ease": float(word.ease),
        "interval_days": word.interval_days,
        "repetitions": word.repetitions,
        "review_count": word.review_count,
        "due_at": word.due_at,
        "next_intervals": _next_intervals(word, now),
    }
    if occurrence is not None:
        result["sentence"], result["document_id"], result["document_title"] = occurrence
    return result


@router.post("/extract")
def extract_text(body: ExtractRequest) -> dict[str, object]:
    """Tokenize pasted text or a page fetched by URL. Open to guests; no database access."""
    source_url: str | None = None
    if body.kind == "url":
        if body.url is None or not body.url.strip():
            raise ApiError(422, "empty_url", "Вставьте ссылку")
        try:
            page_title, text = fetch.import_from_url(body.url.strip())
        except fetch.FetchError as exc:
            raise ApiError(exc.status_code, exc.code, exc.message) from exc
        source_url = body.url.strip()
    else:
        page_title = ""
        if body.text is None or not body.text.strip():
            raise ApiError(422, "empty_text", "Вставьте текст")
        text = body.text
    result = tokenize(text, max_bytes=TRUNCATE_BYTES)
    return {
        "title": body.title or page_title[:300] or _derive_title(result.text),
        "source_url": source_url,
        # Exactly the text that was tokenized: the client saves the article with it.
        "text": result.text,
        "text_sha256": result.text_sha256,
        "truncated": result.truncated,
        "paragraphs": _paragraphs_json(result.paragraphs),
    }


@router.get("/dictionary/{lemma}")
def get_dictionary_entry(
    lemma: str = Path(max_length=words.MAX_LEMMA_LENGTH, pattern=LEMMA_PATTERN),
    db: Session = Depends(get_db),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> dict[str, object]:
    meanings = dictionary_cache.lookup(db, settings.redis_url, lemma)
    return {
        "lemma": lemma.lower(),
        "meanings": [{"translation": m.translation, "source": m.source} for m in meanings],
    }


@router.get("/lemmas")
def get_saved_lemmas(
    request: Request,
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> dict[str, list[str]]:
    user_id = current_user_id(db, request, settings, now)
    return {"lemmas": words.saved_lemmas(db, user_id)}


@router.post("/documents")
def save_document(
    body: DocumentRequest,
    request: Request,
    origin: str | None = Header(default=None),
    csrf_token: str | None = Header(default=None, alias="X-CSRF-Token"),
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> dict[str, object]:
    user_id = mutation_user_id(db, request, settings, now, origin, csrf_token)
    result = tokenize(body.text)
    if not result.text.strip():
        raise ApiError(422, "empty_text", "Текст пустой")
    word_count = sum(1 for p in result.paragraphs for token in p if token.lemma is not None)
    try:
        document = words.save_document(
            db,
            user_id,
            title=body.title or _derive_title(result.text),
            text=result.text,
            source_url=body.source_url,
            word_count=word_count,
            now=now,
        )
    except words.DocumentLimit as exc:
        raise ApiError(409, "document_limit", "Удалите старую статью") from exc
    except ValueError as exc:
        raise ApiError(422, "invalid_document", "Статью нельзя сохранить") from exc
    db.commit()
    return _document_json(document)


@router.get("/documents")
def list_documents(
    request: Request,
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> list[dict[str, object]]:
    user_id = current_user_id(db, request, settings, now)
    return [_document_json(document) for document in words.list_documents(db, user_id)]


@router.get("/documents/{document_id}")
def get_document(
    document_id: UUID,
    request: Request,
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> dict[str, object]:
    user_id = current_user_id(db, request, settings, now)
    try:
        document = words.get_document(db, user_id, document_id)
    except words.NotFound as exc:
        raise ApiError(404, "document_not_found", "Статья не найдена") from exc
    result = tokenize(document.text)
    return {**_document_json(document), "paragraphs": _paragraphs_json(result.paragraphs)}


@router.patch("/documents/{document_id}")
def update_position(
    document_id: UUID,
    body: PositionRequest,
    request: Request,
    origin: str | None = Header(default=None),
    csrf_token: str | None = Header(default=None, alias="X-CSRF-Token"),
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> dict[str, object]:
    user_id = mutation_user_id(db, request, settings, now, origin, csrf_token)
    try:
        words.set_last_paragraph(db, user_id, document_id, body.last_paragraph)
        document = words.get_document(db, user_id, document_id)
    except words.NotFound as exc:
        raise ApiError(404, "document_not_found", "Статья не найдена") from exc
    result = _document_json(document)
    db.commit()
    return result


@router.delete("/documents/{document_id}", status_code=204)
def delete_document(
    document_id: UUID,
    request: Request,
    origin: str | None = Header(default=None),
    csrf_token: str | None = Header(default=None, alias="X-CSRF-Token"),
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> Response:
    user_id = mutation_user_id(db, request, settings, now, origin, csrf_token)
    try:
        words.delete_document(db, user_id, document_id)
    except words.NotFound as exc:
        raise ApiError(404, "document_not_found", "Статья не найдена") from exc
    db.commit()
    return Response(status_code=204)


@router.put("/words/{lemma}")
def save_word(
    body: SaveWordRequest,
    request: Request,
    lemma: str = Path(max_length=words.MAX_LEMMA_LENGTH, pattern=LEMMA_PATTERN),
    origin: str | None = Header(default=None),
    csrf_token: str | None = Header(default=None, alias="X-CSRF-Token"),
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> dict[str, object]:
    user_id = mutation_user_id(db, request, settings, now, origin, csrf_token)
    try:
        word = words.save_word(
            db,
            user_id,
            lemma=lemma,
            translation=body.translation,
            sentence=body.sentence,
            document_id=body.document_id,
            now=now,
        )
    except words.NotFound as exc:
        raise ApiError(404, "document_not_found", "Статья не найдена") from exc
    except ValueError as exc:
        raise ApiError(422, "invalid_word", "Слово нельзя сохранить") from exc
    result = _word_json(word, now)
    db.commit()
    return result


@router.get("/words")
def list_words(
    request: Request,
    due: Literal["today"] | None = None,
    document_id: UUID | None = None,
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> list[dict[str, object]]:
    user_id = current_user_id(db, request, settings, now)
    found = words.list_words(
        db, user_id, due_before=now if due == "today" else None, document_id=document_id
    )
    occurrences = words.latest_occurrences(db, user_id, [word.id for word in found], document_id)
    return [_word_json(word, now, occurrences.get(word.id)) for word in found]


@router.post("/words/{word_id}/review")
def review_word(
    word_id: UUID,
    body: ReviewRequest,
    request: Request,
    origin: str | None = Header(default=None),
    csrf_token: str | None = Header(default=None, alias="X-CSRF-Token"),
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> dict[str, object]:
    user_id = mutation_user_id(db, request, settings, now, origin, csrf_token)
    try:
        word = words.review_word(
            db, user_id, word_id, words.Rating(body.rating), body.expected_review_count, now
        )
    except words.NotFound as exc:
        raise ApiError(404, "word_not_found", "Слово не найдено") from exc
    except words.StaleReview as exc:
        raise ApiError(409, "stale_review", "Слово уже оценено") from exc
    result = _word_json(word, now)
    db.commit()
    return result


@router.patch("/words/{word_id}")
def update_word(
    word_id: UUID,
    body: TranslationRequest,
    request: Request,
    origin: str | None = Header(default=None),
    csrf_token: str | None = Header(default=None, alias="X-CSRF-Token"),
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> dict[str, object]:
    user_id = mutation_user_id(db, request, settings, now, origin, csrf_token)
    try:
        word = words.update_translation(db, user_id, word_id, body.translation, now)
    except words.NotFound as exc:
        raise ApiError(404, "word_not_found", "Слово не найдено") from exc
    except ValueError as exc:
        raise ApiError(422, "invalid_word", "Перевод пустой") from exc
    result = _word_json(word, now)
    db.commit()
    return result


@router.delete("/words/{word_id}", status_code=204)
def delete_word(
    word_id: UUID,
    request: Request,
    origin: str | None = Header(default=None),
    csrf_token: str | None = Header(default=None, alias="X-CSRF-Token"),
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> Response:
    user_id = mutation_user_id(db, request, settings, now, origin, csrf_token)
    try:
        words.delete_word(db, user_id, word_id)
    except words.NotFound as exc:
        raise ApiError(404, "word_not_found", "Слово не найдено") from exc
    db.commit()
    return Response(status_code=204)
