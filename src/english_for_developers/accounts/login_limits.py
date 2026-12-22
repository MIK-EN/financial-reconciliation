"""Pauses after failed sign-ins: 30 s after five, doubling up to 15 minutes.

The attempt is counted and committed before the password is checked, so
parallel requests cannot exceed the limit and a failing answer cannot roll the
counter back. A success deletes the counter. Refusals during a pause change
nothing, so the pause never grows while one waits.
"""

from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from english_for_developers.accounts.keyed_hash import keyed_hash
from english_for_developers.accounts.mail_limits import too_many
from english_for_developers.storage.email_models import AuthThrottle

SCOPE = "login_id"
FREE_ATTEMPTS = 5
FIRST_PAUSE = timedelta(seconds=30)
MAX_PAUSE = timedelta(minutes=15)
FORGET_AFTER = timedelta(hours=24)


def login_key(pepper: str, user_id: UUID | None, identifier: str) -> str:
    """One budget per account, whichever name is used; unknown names count too."""
    value = f"id:{identifier}" if user_id is None else f"user:{user_id}"
    return keyed_hash(pepper, SCOPE, value)


def _pause(failures: int) -> timedelta:
    doubled: timedelta = FIRST_PAUSE * 2 ** min(failures - FREE_ATTEMPTS, 10)
    return min(doubled, MAX_PAUSE)


def reserve_attempt(db: Session, key: str) -> None:
    """Count one attempt in its own transaction, or raise 429 with the time left."""
    with db.begin():
        # DO UPDATE, not DO NOTHING: it locks an existing row, so a parallel
        # success cannot delete it before the SELECT below.
        db.execute(
            insert(AuthThrottle)
            .values(scope=SCOPE, key_hmac=key, window_start=datetime.now(UTC), count=0)
            .on_conflict_do_update(
                index_elements=[AuthThrottle.scope, AuthThrottle.key_hmac],
                set_={"count": AuthThrottle.count},
            )
        )
        row = db.scalars(
            select(AuthThrottle)
            .where(AuthThrottle.scope == SCOPE, AuthThrottle.key_hmac == key)
            .with_for_update()
            .execution_options(populate_existing=True)
        ).one()
        now = datetime.now(UTC)  # The row lock may have been waited for.
        if row.window_start <= now - FORGET_AFTER:
            row.count, row.blocked_until = 0, None
        if row.blocked_until is not None and row.blocked_until > now:
            raise too_many(row.blocked_until - now)
        row.count += 1
        row.window_start = now
        if row.count >= FREE_ATTEMPTS:
            row.blocked_until = now + _pause(row.count)
