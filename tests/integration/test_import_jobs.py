"""Import jobs through a real broker and a real prefork worker."""

import os
import subprocess
import sys
import time
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from redis import Redis

from english_for_developers.jobs import store
from english_for_developers.jobs.app import TASK_NAME, make_app

ROOT = Path(__file__).parents[2]


@pytest.fixture
def worker(tmp_path: Path, test_redis: Redis) -> Iterator[None]:
    command = [sys.executable, "-m", "celery", "-A", "tests.integration.celery_worker_app"]
    options = ["worker", "--concurrency=1", "--pool=prefork", "-Q", "imports"]
    quiet = ["--without-gossip", "--without-mingle", "--without-heartbeat"]
    environment = {**os.environ, "REDIS_URL": os.environ["TEST_REDIS_URL"], "TMPDIR": str(tmp_path)}
    with (tmp_path / "worker.log").open("w") as log:
        process = subprocess.Popen(
            command + options + quiet, cwd=ROOT, env=environment, stdout=log, stderr=log
        )
        try:
            yield
        finally:
            process.terminate()
            try:
                process.wait(timeout=20)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def _run(test_redis: Redis, url: str) -> store.Job:
    job_id = str(uuid4())
    store.create(test_redis, job_id)
    make_app(os.environ["TEST_REDIS_URL"]).send_task(TASK_NAME, args=[job_id, url])
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        job = store.read(test_redis, job_id)
        assert job is not None
        if job.status in {"done", "failed"}:
            return job
        time.sleep(0.1)
    pytest.fail("the job did not finish")


def test_the_worker_delivers_every_outcome(worker: None, test_redis: Redis) -> None:
    url = "https://example.test/page"
    assert _run(test_redis, url).article == store.Article(
        "Title", "First paragraph.\n\nSecond paragraph.", url, False
    )
    assert _run(test_redis, "https://example.test/refused").code == "not_html"
    assert _run(test_redis, "https://example.test/broken").code == "import_failed"


def test_a_page_that_kills_the_worker_fails_after_two_starts(
    worker: None, test_redis: Redis
) -> None:
    job = _run(test_redis, "https://example.test/kill")

    assert (job.status, job.code) == ("failed", "import_failed")
    (attempts,) = test_redis.keys("import:attempts:*")
    assert test_redis.get(attempts) == b"3", "two starts ran, the third delivery only failed it"
    # The worker is still alive for the next job.
    assert _run(test_redis, "https://example.test/page").status == "done"
