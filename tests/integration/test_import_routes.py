"""The import API against a real Redis; the worker is played by the job store."""

import os
import socket
import time
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient
from redis import Redis

from english_for_developers.api import import_routes
from english_for_developers.app import create_app
from english_for_developers.jobs import store

BASE = "/api/v1/reader/imports"
URL = "https://example.test/page"


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("REDIS_URL", os.environ["TEST_REDIS_URL"])
    return TestClient(create_app(), base_url="http://testserver")


def _create(client: TestClient, url: str = URL) -> str:
    response = client.post(BASE, json={"url": url})
    assert response.status_code == 202, response.text
    return response.json()["id"]


def test_a_job_is_queued_with_its_record(client: TestClient, test_redis: Redis) -> None:
    job_id = _create(client, f"  {URL} ")

    response = client.get(f"{BASE}/{job_id}")

    assert response.json() == {"status": "queued"}
    assert response.headers["cache-control"] == "no-store"
    assert test_redis.llen("imports") == 1
    message = test_redis.lindex("imports", 0)
    assert message is not None and b"import_article" in message


@pytest.mark.parametrize(
    ("url", "code"),
    [
        ("   ", "empty_url"),
        ("ftp://example.test/", "invalid_url"),
        ("https://user:secret@example.test/", "invalid_url"),
        ("https://example.test:8080/", "invalid_url"),
        ("not a link", "invalid_url"),
    ],
)
def test_a_malformed_link_is_not_queued(
    client: TestClient, test_redis: Redis, url: str, code: str
) -> None:
    response = client.post(BASE, json={"url": url})

    assert (response.status_code, response.json()["code"]) == (422, code)
    assert test_redis.keys("*") == []


def test_a_done_job_returns_the_article(client: TestClient, test_redis: Redis) -> None:
    job_id = _create(client)
    store.finish(test_redis, job_id, store.Article("", "# Head\n\nWe deploy.", URL, True))

    body = client.get(f"{BASE}/{job_id}").json()

    article = body["article"]
    assert (body["status"], article["title"], article["truncated"]) == ("done", "Head", True)
    assert article["source_url"] == URL and article["text"] == "# Head\n\nWe deploy."
    assert article["paragraphs"] and len(article["text_sha256"]) == 64


@pytest.mark.parametrize(
    ("code", "message"),
    [
        ("not_html", "Это не веб-страница (нужен HTML)"),
        ("import_failed", import_routes.FAILED_MESSAGE),
    ],
)
def test_a_failed_job_explains_itself(
    client: TestClient, test_redis: Redis, code: str, message: str
) -> None:
    job_id = _create(client)
    store.fail(test_redis, job_id, code)

    body = client.get(f"{BASE}/{job_id}").json()

    assert body == {"status": "failed", "code": code, "message": message}


def test_an_unknown_job_and_a_bad_id(client: TestClient) -> None:
    missing = client.get(f"{BASE}/00000000-0000-4000-8000-000000000000")

    assert (missing.status_code, missing.json()["code"]) == (404, "import_not_found")
    assert client.get(f"{BASE}/nonsense").status_code == 422


def test_a_full_queue_refuses(client: TestClient, test_redis: Redis) -> None:
    for _ in range(store.MAX_WAITING):
        _create(client)

    response = client.post(BASE, json={"url": URL})

    assert (response.status_code, response.json()["code"]) == (503, "import_busy")
    assert test_redis.llen("imports") == store.MAX_WAITING


def test_parallel_requests_cannot_overfill_the_queue(client: TestClient, test_redis: Redis) -> None:
    with ThreadPoolExecutor(max_workers=20) as pool:
        responses = list(pool.map(lambda _: client.post(BASE, json={"url": URL}), range(30)))

    assert [r.status_code for r in responses].count(202) == store.MAX_WAITING
    assert test_redis.llen("imports") == store.MAX_WAITING


def test_a_started_job_frees_its_place(client: TestClient, test_redis: Redis) -> None:
    ids = [_create(client) for _ in range(store.MAX_WAITING)]

    test_redis.rpop("imports")  # The worker takes the message, then starts the job.
    assert store.start(test_redis, ids[0])

    _create(client)


def test_a_stopped_worker_cannot_let_the_queue_grow(client: TestClient, test_redis: Redis) -> None:
    for _ in range(store.MAX_WAITING):
        _create(client)
    test_redis.delete(store.WAITING_KEY)  # The places have expired, the messages have not.

    response = client.post(BASE, json={"url": URL})

    assert (response.status_code, response.json()["code"]) == (503, "import_busy")
    assert test_redis.llen("imports") == store.MAX_WAITING


def _silent_server() -> socket.socket:
    server = socket.socket()
    server.bind(("127.0.0.1", 0))
    server.listen(16)
    return server


@pytest.mark.parametrize("kind", ["unset", "refused", "silent", "malformed"])
def test_without_redis_both_routes_answer_503_quickly(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    server = _silent_server()
    urls = {
        "unset": "",
        "refused": "redis://127.0.0.1:1/0",
        "silent": f"redis://127.0.0.1:{server.getsockname()[1]}/0",
        "malformed": "not-a-url",
    }
    monkeypatch.setenv("REDIS_URL", urls[kind])
    try:
        started = time.monotonic()
        responses = [
            client.post(BASE, json={"url": URL}),
            client.get(f"{BASE}/00000000-0000-4000-8000-000000000000"),
        ]
        assert time.monotonic() - started < 6
    finally:
        server.close()
    for response in responses:
        assert (response.status_code, response.json()["code"]) == (503, "import_unavailable")


def test_a_broker_that_refuses_the_publication_answers_503(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, test_redis: Redis
) -> None:
    """The record is written, then the broker goes away."""
    real = import_routes.make_app
    monkeypatch.setattr(import_routes, "make_app", lambda _url: real("redis://127.0.0.1:1/0"))
    started = time.monotonic()

    response = client.post(BASE, json={"url": URL})

    assert (response.status_code, response.json()["code"]) == (503, "import_unavailable")
    assert time.monotonic() - started < 6
    assert test_redis.keys("*") == [], "the place in the queue is given back"
