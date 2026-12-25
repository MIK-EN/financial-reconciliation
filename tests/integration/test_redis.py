import os

from english_for_developers.redis_client import redis_client


def test_the_client_talks_to_the_configured_server(test_redis):
    client = redis_client(os.environ["TEST_REDIS_URL"])

    client.set("probe", "1", ex=60)

    assert test_redis.get("probe") == b"1"
