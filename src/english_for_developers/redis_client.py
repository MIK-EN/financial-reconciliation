"""The process-wide Redis client.

Short socket timeouts and no retries: every caller decides for itself what a
Redis outage means, and a request must not wait for it.
"""

from functools import lru_cache

from redis import Redis
from redis.backoff import NoBackoff
from redis.retry import Retry

DEFAULT_TIMEOUT = 1.0


@lru_cache(maxsize=8)
def redis_client(url: str, timeout: float = DEFAULT_TIMEOUT) -> Redis:
    """Return the shared client; it connects on first use, not here."""
    return Redis.from_url(
        url,
        socket_timeout=timeout,
        socket_connect_timeout=timeout,
        retry=Retry(NoBackoff(), 0),
    )
