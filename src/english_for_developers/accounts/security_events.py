"""What happened to an account: one log line and one row per event.

Never an address, IP, code, token or password: `meta` carries keyed hashes and
reason codes only.
"""

import logging
from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import event
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, SessionTransaction

from english_for_developers.accounts.keyed_hash import keyed_hash
from english_for_developers.storage.email_models import SecurityEvent

logger = logging.getLogger("english_for_developers.auth")
# Log lines wait here for the commit: a rolled back event did not happen.
_PENDING = "security_event_lines"


@event.listens_for(Session, "after_commit")
def _log_committed(session: Session) -> None:
    for kind, user_id in session.info.pop(_PENDING, []):
        logger.info("%s user_id=%s", kind, user_id or "-")


@event.listens_for(Session, "after_transaction_end")
def _drop_rolled_back(session: Session, transaction: SessionTransaction) -> None:
    if transaction.parent is None:
        session.info.pop(_PENDING, None)


def name_hash(pepper: str, name: str) -> dict[str, str]:
    """Lets events of one unknown address be grouped without storing it."""
    return {"name_hmac": keyed_hash(pepper, "event", name)} if pepper else {}


def add_event(
    db: Session, kind: str, user_id: UUID | None = None, meta: dict[str, str] | None = None
) -> None:
    """Record inside the caller's transaction: it happened only if that commits."""
    db.add(
        SecurityEvent(
            id=uuid4(), user_id=user_id, kind=kind, created_at=datetime.now(UTC), meta=meta or {}
        )
    )
    db.info.setdefault(_PENDING, []).append((kind, user_id))


def record_failure(
    db: Session, kind: str, user_id: UUID | None = None, meta: dict[str, str] | None = None
) -> None:
    """Commit on its own, so the failing request does not roll the record back.

    Best effort: a broken journal must not turn a refusal into another answer.
    """
    try:
        with db.begin():
            add_event(db, kind, user_id, meta)
    except SQLAlchemyError as error:
        logger.error("auth.event_lost kind=%s error=%s", kind, type(error).__name__)
