"""Cache-aside for dictionary lookups: Redis, then PostgreSQL, then Redis again.

Keys carry the SHA of the loaded dictionary, so a new dictionary does not see
old entries. The process reads the SHA once: a release restarts it, and until
then it may store new words under the old SHA, for one TTL at most. Only found
words are stored, so unknown input cannot fill the memory. Any Redis error is a
miss: the dictionary works without Redis.
"""

import json

from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.orm import Session

from english_for_developers.reader import dictionary
from english_for_developers.reader.dictionary import Meaning
from english_for_developers.redis_client import redis_client
from english_for_developers.storage.models import DictionaryVersion

TTL_SECONDS = 60 * 60
TIMEOUT = 0.1

_version: str | None = None


def forget_version() -> None:
    global _version
    _version = None


def _dictionary_version(db: Session) -> str | None:
    global _version
    if _version is None:
        _version = db.scalar(
            select(DictionaryVersion.content_sha256).where(DictionaryVersion.id == 1)
        )
    return _version


def lookup(db: Session, redis_url: str, lemma: str) -> list[Meaning]:
    lemma = lemma.lower()
    version = _dictionary_version(db) if redis_url else None
    if version is None:
        return dictionary.lookup(db, lemma)
    key = f"dict:{version}:{lemma}"
    try:
        client = redis_client(redis_url, TIMEOUT)
        cached = client.get(key)
        if isinstance(cached, bytes):
            return [Meaning(translation, source) for translation, source in json.loads(cached)]
    except (RedisError, ValueError, TypeError):
        # Unreachable or unreadable: do not spend a second timeout on writing.
        return dictionary.lookup(db, lemma)
    meanings = dictionary.lookup(db, lemma)
    if meanings:
        value = json.dumps([[m.translation, m.source] for m in meanings], ensure_ascii=False)
        try:
            client.set(key, value, ex=TTL_SECONDS)
        except RedisError:
            pass
    return meanings
