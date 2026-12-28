"""The Celery application: one queue, one job at a time, delivery at least once.

Run the worker with `celery -A english_for_developers.jobs.app worker`.
"""

import os
import tempfile
from functools import lru_cache
from pathlib import Path
from typing import Any

from celery import Celery, bootsteps
from redis.exceptions import RedisError

from english_for_developers.redis_client import redis_client

QUEUE = "imports"
TASK_NAME = "import_article"
# A task not acknowledged for this long is delivered again, so it must end sooner.
VISIBILITY_TIMEOUT = 60
SOFT_TIME_LIMIT = 25
TIME_LIMIT = 30
HEARTBEAT = Path(tempfile.gettempdir()) / "worker.heartbeat"
HEARTBEAT_SECONDS = 10.0


def beat(redis_url: str) -> None:
    """Touch the file only while the broker answers: the healthcheck reads its age."""
    try:
        redis_client(redis_url).ping()
    except (RedisError, ValueError):
        return
    HEARTBEAT.touch()


class Heartbeat(bootsteps.StartStopStep):  # type: ignore[misc]
    requires = {"celery.worker.components:Timer"}

    def start(self, worker: Any) -> None:
        url = worker.app.conf.broker_url
        beat(url)
        self.timer = worker.timer.call_repeatedly(HEARTBEAT_SECONDS, beat, (url,))

    def stop(self, worker: Any) -> None:
        self.timer.cancel()


@lru_cache(maxsize=2)
def make_app(redis_url: str) -> Celery:
    app = Celery(
        "english_for_developers",
        broker=redis_url or None,
        include=["english_for_developers.jobs.import_article"],
        set_as_current=False,
    )
    app.conf.update(
        task_default_queue=QUEUE,
        task_serializer="json",
        accept_content=["json"],
        # Statuses live in our own records: Celery answers PENDING for unknown ids.
        task_ignore_result=True,
        task_acks_late=True,
        task_reject_on_worker_lost=True,
        task_soft_time_limit=SOFT_TIME_LIMIT,
        task_time_limit=TIME_LIMIT,
        worker_prefetch_multiplier=1,
        worker_enable_remote_control=False,
        broker_transport_options={
            "visibility_timeout": VISIBILITY_TIMEOUT,
            "socket_timeout": 5,
            "socket_connect_timeout": 2,
            # A publication must not wait for a lost broker: one quick retry.
            # The worker reconnects by broker_connection_max_retries instead.
            "max_retries": 1,
            "interval_start": 0,
            "interval_step": 0.2,
        },
        broker_connection_retry_on_startup=True,
        broker_connection_max_retries=None,
    )
    app.steps["worker"].add(Heartbeat)
    return app


app = make_app(os.environ.get("REDIS_URL", "").strip())
