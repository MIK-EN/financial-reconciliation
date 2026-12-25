"""Pauses after failed sign-ins: 30 s after five, doubling up to 15 minutes.

The counter lives in Redis. One Lua script counts the attempt before the
password is checked, so parallel requests cannot exceed the limit and a failing
answer cannot roll the counter back. A success deletes the counter. Refusals
during a pause change nothing, so the pause never grows while one waits. The
key expires a day after the last counted attempt.
"""

import logging
from datetime import timedelta
from typing import cast
from uuid import UUID

from redis.exceptions import RedisError

from english_for_developers.accounts.keyed_hash import keyed_hash
from english_for_developers.accounts.mail_limits import too_many
from english_for_developers.api.errors import ApiError
from english_for_developers.redis_client import redis_client

SCOPE = "login_id"
FREE_ATTEMPTS = 5
FIRST_PAUSE = timedelta(seconds=30)
MAX_PAUSE = timedelta(minutes=15)
FORGET_AFTER = timedelta(hours=24)
# The attempt is reserved while a hashing slot is held, and registration and
# password reset need those slots: a silent Redis must release them quickly.
RESERVE_TIMEOUT = 0.2
logger = logging.getLogger("english_for_developers.auth")

# Returns the milliseconds left of a pause, or 0 when the attempt is counted.
# The clock is the server's, so every API process agrees on it.
_RESERVE = """
local time = redis.call('TIME')
local now = time[1] * 1000 + math.floor(time[2] / 1000)
local blocked = tonumber(redis.call('HGET', KEYS[1], 'blocked_until') or 0)
if blocked > now then
    return blocked - now
end
local count = redis.call('HINCRBY', KEYS[1], 'count', 1)
redis.call('HSET', KEYS[1], 'seen', now)
local free = tonumber(ARGV[1])
if count >= free then
    local pause = math.min(tonumber(ARGV[2]) * 2 ^ math.min(count - free, 10), tonumber(ARGV[3]))
    redis.call('HSET', KEYS[1], 'blocked_until', now + pause)
end
redis.call('PEXPIRE', KEYS[1], ARGV[4])
return 0
"""


def login_key(pepper: str, user_id: UUID | None, identifier: str) -> str:
    """One budget per account, whichever name is used; unknown names count too."""
    value = f"id:{identifier}" if user_id is None else f"user:{user_id}"
    return keyed_hash(pepper, SCOPE, value)


def _milliseconds(span: timedelta) -> int:
    return span // timedelta(milliseconds=1)


def _unavailable() -> ApiError:
    return ApiError(503, "login_unavailable", "Password sign-in is temporarily unavailable")


def reserve_attempt(redis_url: str, key: str) -> None:
    """Count one attempt, or raise 429 with the time left.

    Without Redis the password is not checked at all (503): an unlimited sign-in
    is worse than a closed one.
    """
    if not redis_url:
        raise _unavailable()
    try:
        script = redis_client(redis_url, RESERVE_TIMEOUT).register_script(_RESERVE)
        left = cast(
            int,
            script(
                keys=[f"login:{key}"],
                args=[
                    FREE_ATTEMPTS,
                    _milliseconds(FIRST_PAUSE),
                    _milliseconds(MAX_PAUSE),
                    _milliseconds(FORGET_AFTER),
                ],
            ),
        )
    except (RedisError, ValueError):  # ValueError: a malformed REDIS_URL.
        logger.error("sign-in limit is unavailable")
        raise _unavailable() from None
    if left:
        raise too_many(timedelta(milliseconds=left))


def clear_attempts(redis_url: str, key: str) -> None:
    """Forget the failures after the database commit; a lost delete only expires."""
    if not redis_url:
        return
    try:
        redis_client(redis_url).delete(f"login:{key}")
    except (RedisError, ValueError):
        logger.warning("sign-in counter was not cleared")
