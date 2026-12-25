import socket

import pytest
from redis.exceptions import ConnectionError, TimeoutError

from english_for_developers.redis_client import redis_client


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
        with pytest.raises((TimeoutError, ConnectionError)):
            client.ping()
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
