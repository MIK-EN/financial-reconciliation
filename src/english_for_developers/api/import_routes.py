"""Import of an article by link: queue a job, then ask for its outcome.

Open to guests. The random job id is the right to read the result, which holds
only the text of a public page.
"""

from uuid import UUID, uuid4

from fastapi import APIRouter, Depends
from kombu.exceptions import OperationalError
from pydantic import BaseModel, ConfigDict, Field
from redis import Redis
from redis.exceptions import RedisError

from english_for_developers.api.article_json import article_json
from english_for_developers.api.dependencies import get_settings
from english_for_developers.api.errors import ApiError
from english_for_developers.jobs import store
from english_for_developers.jobs.app import TASK_NAME, make_app
from english_for_developers.reader import fetch, words
from english_for_developers.reader.text import TRUNCATE_BYTES, tokenize
from english_for_developers.redis_client import redis_client
from english_for_developers.settings import Settings

FAILED_MESSAGE = "Не удалось импортировать страницу"

router = APIRouter(prefix="/api/v1/reader/imports")


class ImportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    url: str = Field(max_length=words.MAX_URL_LENGTH)


def _unavailable() -> ApiError:
    return ApiError(
        503, "import_unavailable", "Импорт по ссылке временно недоступен. Вставьте текст"
    )


def _redis(settings: Settings) -> Redis:
    if not settings.redis_url:
        raise _unavailable()
    try:
        return redis_client(settings.redis_url)
    except ValueError:  # A malformed REDIS_URL.
        raise _unavailable() from None


@router.post("", status_code=202)
def create_import(
    body: ImportRequest,
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> dict[str, str]:
    url = body.url.strip()
    if not url:
        raise ApiError(422, "empty_url", "Вставьте ссылку")
    try:
        # The form only: the worker resolves the name and checks the addresses.
        fetch.check_url_form(url)
    except fetch.FetchError as error:
        raise ApiError(error.status_code, error.code, error.message) from error
    redis = _redis(settings)
    job_id = str(uuid4())
    try:
        if not store.create(redis, job_id):
            busy = fetch.FetchError("import_busy")
            raise ApiError(busy.status_code, busy.code, busy.message)
        try:
            make_app(settings.redis_url).send_task(TASK_NAME, args=[job_id, url], retry=False)
        except OperationalError:
            store.discard(redis, job_id)
            raise
    except (RedisError, OperationalError):
        raise _unavailable() from None
    return {"id": job_id}


@router.get("/{job_id}")
def get_import(
    job_id: UUID,
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> dict[str, object]:
    try:
        job = store.read(_redis(settings), str(job_id))
    except RedisError:
        raise _unavailable() from None
    if job is None:
        raise ApiError(404, "import_not_found", "Импорт не найден. Повторите")
    if job.article is not None:
        article = job.article
        result = tokenize(article.text, max_bytes=TRUNCATE_BYTES)
        return {
            "status": job.status,
            "article": article_json(
                result,
                title=article.title,
                source_url=article.source_url,
                truncated=article.truncated,
            ),
        }
    if job.code is not None:
        message = (
            FAILED_MESSAGE if job.code == "import_failed" else fetch.FetchError(job.code).message
        )
        return {"status": job.status, "code": job.code, "message": message}
    return {"status": job.status}
