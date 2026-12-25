"""Download and extract one page outside the API process."""

import logging
from typing import Any

from celery import shared_task

from english_for_developers.jobs import store
from english_for_developers.jobs.app import TASK_NAME
from english_for_developers.reader import fetch
from english_for_developers.reader.text import TRUNCATE_BYTES, normalize_text, truncate_text
from english_for_developers.redis_client import redis_client

MAX_TITLE_LENGTH = 300
logger = logging.getLogger("english_for_developers.jobs")


@shared_task(name=TASK_NAME, bind=True)  # type: ignore[untyped-decorator]
def import_article(task: Any, job_id: str, url: str) -> None:
    redis = redis_client(task.app.conf.broker_url)
    if not store.start(redis, job_id):
        return
    try:
        title, raw = fetch.import_from_url(url)
        text, truncated = truncate_text(normalize_text(raw), TRUNCATE_BYTES)
        article = store.Article(title[:MAX_TITLE_LENGTH], text, url, truncated)
        store.finish(redis, job_id, article)
    except fetch.FetchError as error:
        store.fail(redis, job_id, error.code)
    except Exception as error:  # The soft time limit too.
        # The class only: messages may repeat the address or the page text.
        logger.error("import.failed id=%s error=%s", job_id, type(error).__name__)
        store.fail(redis, job_id, "import_failed")
