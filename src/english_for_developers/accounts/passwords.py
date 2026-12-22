"""Username validation and Argon2 password hashing."""

import re
from collections.abc import Iterator
from contextlib import contextmanager
from threading import BoundedSemaphore, local

from pwdlib import PasswordHash
from pwdlib.exceptions import UnknownHashError

_PASSWORD_HASH = PasswordHash.recommended()
# One budget for registration, sign-in and reset: each Argon2 run takes 64 MiB.
_SLOTS = BoundedSemaphore(4)
SLOT_WAIT_SECONDS = 2.0
_HELD = local()


class HashingBusy(Exception):
    """Every hashing slot stayed taken: the caller answers 503."""


@contextmanager
def hashing_slot() -> Iterator[None]:
    """Hold one slot; `hash_password` and `verify_password` inside reuse it."""
    if getattr(_HELD, "slot", False):
        yield
        return
    if not _SLOTS.acquire(timeout=SLOT_WAIT_SECONDS):
        raise HashingBusy
    _HELD.slot = True
    try:
        yield
    finally:
        _HELD.slot = False
        _SLOTS.release()


def normalize_username(value: str) -> str:
    username = value.strip().lower()
    if re.fullmatch(r"[a-z0-9_]{3,32}", username) is None:
        raise ValueError("username must contain 3–32 ASCII letters, digits or underscores")
    return username


def hash_password(password: str) -> str:
    if not 15 <= len(password) <= 128:
        raise ValueError("password must contain 15–128 characters")
    with hashing_slot():
        return _PASSWORD_HASH.hash(password)


def verify_password(password: str, password_hash: str) -> bool:
    if not password_hash.isascii():
        return False
    try:
        with hashing_slot():
            return _PASSWORD_HASH.verify(password, password_hash)
    except UnknownHashError:
        return False
