"""The dictionary cache against a real Redis and PostgreSQL."""

import os
import time
from collections.abc import Iterator

import pytest
from redis import Redis
from sqlalchemy import text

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
