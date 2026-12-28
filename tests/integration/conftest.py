import os
from collections.abc import Iterator

import pytest
from redis import Redis
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session


@pytest.fixture(scope="session")
def test_engine() -> Iterator[Engine]:
    database_url = os.environ.get("TEST_DATABASE_URL")
    if not database_url:
        pytest.fail("TEST_DATABASE_URL must point to a dedicated disposable database")
    database_name = make_url(database_url).database
    if database_name is None or not database_name.endswith("_test"):
        pytest.fail("TEST_DATABASE_URL database name must end with _test")

    engine = create_engine(database_url, pool_pre_ping=True)
    try:
        yield engine
    finally:
        engine.dispose()


@pytest.fixture(autouse=True)
def clean_test_database(test_engine: Engine) -> Iterator[None]:
    with test_engine.begin() as connection:
        connection.execute(
            text(
                "TRUNCATE TABLE browser_sessions, content_bundles, trainer_bundles, users, "
                "dictionary_entries, dictionary_version, email_outbox, auth_throttle CASCADE"
            )
        )
    yield


@pytest.fixture(scope="session")
def test_redis() -> Iterator[Redis]:
    redis_url = os.environ.get("TEST_REDIS_URL")
    if not redis_url:
        pytest.fail("TEST_REDIS_URL must point to a dedicated disposable database")
    client = Redis.from_url(redis_url, socket_timeout=2, socket_connect_timeout=2)
    # Database 0 is the one of the development site; it is never flushed.
    if not client.connection_pool.connection_kwargs.get("db"):
        pytest.fail("TEST_REDIS_URL must name a database other than 0")
    try:
        yield client
    finally:
        client.close()


@pytest.fixture(autouse=True)
def clean_test_redis(test_redis: Redis) -> Iterator[None]:
    test_redis.flushdb()
    yield


@pytest.fixture
def db_session(test_engine: Engine) -> Iterator[Session]:
    with test_engine.connect() as connection:
        transaction = connection.begin()
        session = Session(bind=connection, join_transaction_mode="create_savepoint")
        try:
            yield session
        finally:
            session.close()
            transaction.rollback()
