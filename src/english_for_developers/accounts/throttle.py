"""Fixed-window limits in PostgreSQL, checked and counted by one statement."""

from datetime import datetime, timedelta

from sqlalchemy import case, delete, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, sessionmaker

from english_for_developers.storage.email_models import AuthThrottle


def consume(
    session: Session,
    scope: str,
    key_hmac: str,
    *,
    limit: int,
    window: timedelta,
    now: datetime,
) -> timedelta | None:
    """Count one attempt if the limit allows it.

    Returns None when allowed, otherwise the time left until the window ends.
    A refused attempt changes nothing. The caller owns the transaction, so a
    rollback releases the reservation; a larger `limit` on the same key uses
    the headroom that smaller limits cannot reach.
    """
    if limit < 1:
        return window
    expired = AuthThrottle.window_start <= now - window
    statement = insert(AuthThrottle).values(
        scope=scope, key_hmac=key_hmac, window_start=now, count=1
    )
    counted = session.scalar(
        statement.on_conflict_do_update(
            index_elements=[AuthThrottle.scope, AuthThrottle.key_hmac],
            set_={
                "count": case((expired, 1), else_=AuthThrottle.count + 1),
                "window_start": case((expired, now), else_=AuthThrottle.window_start),
            },
            where=or_(expired, AuthThrottle.count < limit),
        ).returning(AuthThrottle.count)
    )
    if counted is not None:
        return None
    started = session.scalar(
        select(AuthThrottle.window_start).where(
            AuthThrottle.scope == scope, AuthThrottle.key_hmac == key_hmac
        )
    )
    return window if started is None else started + window - now


def consume_committed(
    factory: sessionmaker[Session],
    scope: str,
    key_hmac: str,
    *,
    limit: int,
    window: timedelta,
    now: datetime,
) -> timedelta | None:
    """`consume` in its own transaction: the attempt survives a failing request."""
    with factory() as session, session.begin():
        return consume(session, scope, key_hmac, limit=limit, window=window, now=now)


def reset(session: Session, scope: str, key_hmac: str) -> None:
    session.execute(
        delete(AuthThrottle).where(AuthThrottle.scope == scope, AuthThrottle.key_hmac == key_hmac)
    )
