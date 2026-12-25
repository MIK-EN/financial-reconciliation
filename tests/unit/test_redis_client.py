import socket
import time

import pytest
from redis.exceptions import ConnectionError, TimeoutError

from english_for_developers.redis_client import DEFAULT_TIMEOUT, redis_client


@pytest.mark.parametrize(("args", "expected"), [((), 1.0), ((0.1,), 0.1)])
def test_both_socket_timeouts_are_set(args: tuple[float, ...], expected: float):
    options = redis_client("redis://127.0.0.1:2/0", *args).connection_pool.connection_kwargs

    assert DEFAULT_TIMEOUT == 1.0
    assert (options["socket_timeout"], options["socket_connect_timeout"]) == (expected, expected)


def test_one_client_per_url_and_timeout():
    url = "redis://127.0.0.1:1/0"

    assert redis_client(url) is redis_client(url)
    assert redis_client(url, 0.1) is not redis_client(url)


def test_a_silent_server_fails_after_one_timeout_without_retries():
    server = socket.socket()
    server.bind(("127.0.0.1", 0))
    server.listen(16)
    server.settimeout(0.2)
    client = redis_client(f"redis://127.0.0.1:{server.getsockname()[1]}/0", 0.1)
    try:
        started = time.monotonic()
        with pytest.raises((TimeoutError, ConnectionError)):
            client.ping()
        assert time.monotonic() - started < 1
        accepted = 0
        try:
            while True:
                server.accept()[0].close()
                accepted += 1
        except OSError:
            pass
        assert accepted == 1
    finally:
        client.close()
        server.close()
