"""Import jobs in Redis: status, outcome and the number of starts.

A job moves queued -> running -> done | failed. A final status never changes,
and a record that has expired is never created again, so a repeated delivery is
harmless. All transitions are Lua scripts: a check and a write cannot be split.
"""

import json
import time
import zlib
from dataclasses import dataclass
from typing import cast

from redis import Redis

from english_for_developers.jobs.app import QUEUE

TTL_SECONDS = 5 * 60
MAX_STARTS = 2
# A record still waiting after this long is reported as failed: after a hard
# kill nobody is left to update it.
STALE_SECONDS = 90
MAX_WAITING = 5
# Jobs accepted and not started yet, scored by their creation time.
WAITING_KEY = "import:waiting"

_CREATE = """
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', tonumber(ARGV[1]) - tonumber(ARGV[2]))
-- The broker's list too: with the worker down its messages outlive their places.
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[3])
    or redis.call('LLEN', KEYS[3]) >= tonumber(ARGV[3]) then
    return 0
end
redis.call('ZADD', KEYS[1], ARGV[1], ARGV[4])
redis.call('EXPIRE', KEYS[1], ARGV[5])
redis.call('HSET', KEYS[2], 'status', 'queued', 'created', ARGV[1])
redis.call('EXPIRE', KEYS[2], ARGV[5])
return 1
"""

# A record past STALE_SECONDS has already been reported as failed: it becomes so
# for good, and nobody works for a reader who has left.
_STALE = """
local status = redis.call('HGET', KEYS[1], 'status')
if status ~= 'queued' and status ~= 'running' then
    return 0
end
local created = tonumber(redis.call('HGET', KEYS[1], 'created'))
if tonumber(ARGV[1]) - created > tonumber(ARGV[2]) then
    redis.call('HSET', KEYS[1], 'status', 'failed', 'code', 'import_failed')
    return 0
end
"""

_START = (
    _STALE
    + """
local starts = redis.call('INCR', KEYS[2])
redis.call('EXPIRE', KEYS[2], ARGV[3])
if starts > tonumber(ARGV[4]) then
    redis.call('HSET', KEYS[1], 'status', 'failed', 'code', 'import_failed')
    return 0
end
redis.call('HSET', KEYS[1], 'status', 'running')
return 1
"""
)

_CLOSE = (
    _STALE
    + """
redis.call('HSET', KEYS[1], 'status', ARGV[3], ARGV[4], ARGV[5])
return 1
"""
)


@dataclass(frozen=True, slots=True)
class Article:
    title: str
    text: str
    source_url: str
    truncated: bool


@dataclass(frozen=True, slots=True)
class Job:
    status: str
    code: str | None = None
    article: Article | None = None


def _job_key(job_id: str) -> str:
    return f"import:job:{job_id}"


def create(redis: Redis, job_id: str) -> bool:
    """Take a place in the queue; False when it is full."""
    script = redis.register_script(_CREATE)
    args: list[str | int | float] = [time.time(), STALE_SECONDS, MAX_WAITING, job_id, TTL_SECONDS]
    return bool(script(keys=[WAITING_KEY, _job_key(job_id), QUEUE], args=args))


def discard(redis: Redis, job_id: str) -> None:
    """Give the place back: the job was never published."""
    redis.zrem(WAITING_KEY, job_id)
    redis.delete(_job_key(job_id))


def start(redis: Redis, job_id: str) -> bool:
    """Count a start; False when the job must not run (again)."""
    script = redis.register_script(_START)
    keys = [_job_key(job_id), f"import:attempts:{job_id}"]
    redis.zrem(WAITING_KEY, job_id)
    return bool(script(keys=keys, args=[*_age(), TTL_SECONDS, MAX_STARTS]))


def _age() -> tuple[float, int]:
    return time.time(), STALE_SECONDS


def finish(redis: Redis, job_id: str, article: Article) -> None:
    fields = [article.title, article.text, article.source_url, article.truncated]
    data = zlib.compress(json.dumps(fields).encode())
    redis.register_script(_CLOSE)(keys=[_job_key(job_id)], args=[*_age(), "done", "data", data])


def fail(redis: Redis, job_id: str, code: str) -> None:
    redis.register_script(_CLOSE)(keys=[_job_key(job_id)], args=[*_age(), "failed", "code", code])


def read(redis: Redis, job_id: str) -> Job | None:
    values = redis.hmget(_job_key(job_id), ["status", "created", "code", "data"])
    status, created, code, data = cast(list[bytes | None], values)
    if status is None or created is None:
        return None
    name = status.decode()
    if name == "done" and data is not None:
        return Job(name, article=Article(*json.loads(zlib.decompress(data))))
    if name == "failed":
        return Job(name, code="import_failed" if code is None else code.decode())
    if time.time() - float(created) > STALE_SECONDS:
        return Job("failed", code="import_failed")
    return Job(name)
