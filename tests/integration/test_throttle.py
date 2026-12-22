"""Atomic counters in auth_throttle."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from threading import Barrier

import pytest
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session, sessionmaker

from english_for_developers.accounts.throttle import consume, consume_committed, reset
from english_for_developers.storage.email_models import AuthThrottle

NOW = datetime(2026, 6, 1, tzinfo=UTC)
HOUR = timedelta(hours=1)
KEY = "k" * 64


@pytest.fixture
def factory(test_engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(bind=test_engine)


def _take(factory: sessionmaker[Session], now: datetime = NOW, **kwargs: object) -> object:
    values = {"scope": "mail_to", "key_hmac": KEY, "limit": 3, "window": HOUR} | kwargs
    return consume_committed(factory, now=now, **values)


def _count(factory: sessionmaker[Session]) -> int | None:
    with factory() as session:
        return session.scalar(select(AuthThrottle.count))


def test_limit_holds_until_the_window_ends(factory: sessionmaker[Session]) -> None:
    assert [_take(factory) for _ in range(3)] == [None, None, None]
    assert _take(factory, NOW + timedelta(minutes=45)) == timedelta(minutes=15)
    assert _count(factory) == 3, "a refused attempt must not extend or grow the window"
    assert _take(factory, NOW + HOUR) is None
    assert _count(factory) == 1


def test_scopes_and_keys_are_independent(factory: sessionmaker[Session]) -> None:
    assert _take(factory, limit=1) is None
    assert _take(factory, limit=1, scope="reset_to") is None
    assert _take(factory, limit=1, key_hmac="x" * 64) is None
    assert _take(factory, limit=1) == HOUR


def test_a_larger_limit_uses_the_reserve_of_the_same_counter(
    factory: sessionmaker[Session],
) -> None:
    assert [_take(factory, limit=2) is None for _ in range(3)] == [True, True, False]
    assert _take(factory, limit=3) is None
    assert _take(factory, limit=3) == HOUR


def test_parallel_attempts_never_exceed_the_limit(factory: sessionmaker[Session]) -> None:
    barrier = Barrier(12)

    def attempt(_: int) -> bool:
        barrier.wait(timeout=10)
        return _take(factory, limit=5) is None

    with ThreadPoolExecutor(max_workers=12) as pool:
        allowed = sum(pool.map(attempt, range(12)))
    assert allowed == 5 and _count(factory) == 5


def test_a_committed_attempt_survives_a_failing_request(
    factory: sessionmaker[Session],
) -> None:
    with pytest.raises(RuntimeError), factory() as request_session, request_session.begin():
        request_session.execute(select(AuthThrottle))
        assert _take(factory) is None
        raise RuntimeError("the request failed")
    assert _count(factory) == 1


def test_reservation_in_the_caller_transaction_is_released_on_rollback(
    factory: sessionmaker[Session],
) -> None:
    with pytest.raises(RuntimeError), factory() as session, session.begin():
        assert consume(session, "mail_day", KEY, limit=1, window=HOUR, now=NOW) is None
        raise RuntimeError("the letter was not queued")
    assert _count(factory) is None


def test_reset_forgets_the_counter(factory: sessionmaker[Session]) -> None:
    _take(factory, limit=1)
    with factory() as session, session.begin():
        reset(session, "mail_to", KEY)
    assert _take(factory, limit=1) is None


@pytest.mark.parametrize("limit", [0, -1])
def test_a_zero_limit_allows_nothing(factory: sessionmaker[Session], limit: int) -> None:
    assert _take(factory, limit=limit) == HOUR
    assert _count(factory) is None
