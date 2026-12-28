"""The dictionary cache against a real Redis and PostgreSQL."""

import os
import socket
import time
from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient
from redis import Redis
from sqlalchemy import text

from english_for_developers.api.dependencies import get_db
from english_for_developers.app import create_app
from english_for_developers.reader import dictionary, dictionary_cache
from english_for_developers.reader.dictionary import Meaning
from english_for_developers.storage.models import DictionaryEntry, DictionaryVersion

VERSION = "a" * 64
BRANCH = [Meaning("ветка", "glossary")]


@pytest.fixture(autouse=True)
def words(db_session) -> Iterator[None]:
    dictionary_cache.forget_version()
    db_session.add(DictionaryVersion(id=1, content_sha256=VERSION))
    db_session.add(DictionaryEntry(lemma="branch", rank=1, translation="ветка", source="glossary"))
    db_session.flush()
    yield
    dictionary_cache.forget_version()


def _url() -> str:
    return os.environ["TEST_REDIS_URL"]


def test_a_found_word_is_read_from_the_database_once(db_session, test_redis: Redis) -> None:
    assert dictionary_cache.lookup(db_session, _url(), "Branch") == BRANCH
    db_session.execute(text("DELETE FROM dictionary_entries"))

    assert dictionary_cache.lookup(db_session, _url(), "branch") == BRANCH
    assert test_redis.keys("*") == [f"dict:{VERSION}:branch".encode()]
    assert 3590 <= test_redis.ttl(f"dict:{VERSION}:branch") <= 3600


def test_an_unknown_word_is_not_stored(db_session, test_redis: Redis) -> None:
    assert dictionary_cache.lookup(db_session, _url(), "zzzz") == []
    assert test_redis.keys("*") == []


def test_a_new_dictionary_has_its_own_keys(db_session, test_redis: Redis) -> None:
    test_redis.set(f"dict:{'b' * 64}:branch", '[["старое", "glossary"]]')

    assert dictionary_cache.lookup(db_session, _url(), "branch") == BRANCH


def test_an_unreadable_entry_falls_back_to_the_database(db_session, test_redis: Redis) -> None:
    test_redis.set(f"dict:{VERSION}:branch", "not json")

    assert dictionary_cache.lookup(db_session, _url(), "branch") == BRANCH


@pytest.mark.parametrize("url", ["", "redis://127.0.0.1:1/0", "not-a-url"])
def test_without_redis_the_database_answers(db_session, url: str) -> None:
    started = time.monotonic()

    assert dictionary_cache.lookup(db_session, url, "branch") == BRANCH
    assert time.monotonic() - started < 1


def test_a_full_redis_does_not_break_the_answer(
    db_session, monkeypatch: pytest.MonkeyPatch, test_redis: Redis
) -> None:
    def full(*_: object, **__: object) -> None:
        raise dictionary_cache.RedisError("OOM command not allowed")

    monkeypatch.setattr(Redis, "set", full)

    assert dictionary_cache.lookup(db_session, _url(), "branch") == dictionary.lookup(
        db_session, "branch"
    )
    assert test_redis.keys("*") == []


def test_a_silent_redis_costs_the_request_a_tenth_of_a_second(db_session) -> None:
    with socket.socket() as server:
        server.bind(("127.0.0.1", 0))
        server.listen(16)
        url = f"redis://127.0.0.1:{server.getsockname()[1]}/0"
        started = time.monotonic()

        assert dictionary_cache.lookup(db_session, url, "branch") == BRANCH

    assert time.monotonic() - started < 0.6


def test_the_route_reads_through_the_cache(db_session, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REDIS_URL", _url())
    app = create_app()
    app.dependency_overrides[get_db] = lambda: db_session
    client = TestClient(app, base_url="http://testserver")
    first = client.get("/api/v1/reader/dictionary/branch").json()
    db_session.execute(text("DELETE FROM dictionary_entries"))

    assert client.get("/api/v1/reader/dictionary/branch").json() == first
    assert first["meanings"] == [{"translation": "ветка", "source": "glossary"}]
