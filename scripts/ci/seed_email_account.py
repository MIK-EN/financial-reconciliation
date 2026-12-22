"""Runs inside the smoke stack: an email account with a live reset link."""

import os
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from uuid import uuid4

from english_for_developers.accounts.passwords import hash_password
from english_for_developers.storage.database import make_session_factory
from english_for_developers.storage.email_models import EmailOutbox, PasswordReset
from english_for_developers.storage.models import User

now = datetime.now(UTC)
with make_session_factory(os.environ["DATABASE_URL"]).begin() as session:
    user = User(
        id=uuid4(),
        email="smoke@example.test",
        email_verified_at=now,
        password_hash=hash_password("synthetic smoke password 1"),
        created_at=now,
    )
    session.add(user)
    session.flush()
    session.add_all(
        [
            PasswordReset(
                id=uuid4(),
                user_id=user.id,
                token_hash=sha256(b"smoke-reset-token").hexdigest(),
                created_at=now,
                expires_at=now + timedelta(minutes=30),
            ),
            EmailOutbox(
                id=uuid4(),
                kind="reset_link",
                to_email=user.email,
                status="queued",
                next_attempt_at=now,
                expires_at=now + timedelta(minutes=30),
                created_at=now,
            ),
        ]
    )
