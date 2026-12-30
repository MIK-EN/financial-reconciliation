"""Teacher role and the code a student gives to a teacher."""

import secrets
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from english_for_developers.accounts.email_address import normalize_email
from english_for_developers.accounts.passwords import normalize_username
from english_for_developers.storage.models import User

STUDENT = "student"
TEACHER = "teacher"
# No 0/O and 1/I: the code is read aloud and retyped by hand.
CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
CODE_LENGTH = 8
_CODE_ATTEMPTS = 5


def new_code() -> str:
    return "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_LENGTH))


def normalize_code(raw: str) -> str:
    return raw.strip().upper()


def ensure_student_code(db: Session, user_id: UUID) -> str:
    """Return the user's code, creating it on first use; the caller owns the transaction."""
    stored = select(User.student_code).where(User.id == user_id)
    code = db.scalar(stored)
    for _ in range(_CODE_ATTEMPTS):
        if code is not None:
            return code
        try:
            with db.begin_nested():
                db.execute(
                    update(User)
                    .where(User.id == user_id, User.student_code.is_(None))
                    .values(student_code=new_code())
                )
        except IntegrityError as exc:
            constraint = getattr(getattr(exc.orig, "diag", None), "constraint_name", None)
            if constraint != "uq_users_student_code":
                raise
        # A concurrent request may have set the code first; its value wins.
        code = db.scalar(stored)
    if code is None:
        raise RuntimeError("Could not generate a unique student code")
    return code


def find_user_id(db: Session, by: str, value: str) -> UUID | None:
    """Look the account up by "code", "username" or "email"."""
    if by == "code":
        condition = User.student_code == normalize_code(value)
    elif by == "username":
        condition = User.username == normalize_username(value)
    elif by == "email":
        condition = User.email == normalize_email(value)
    else:
        raise ValueError("Unknown user selector")
    return db.scalar(select(User.id).where(condition))


def set_role(db: Session, user_id: UUID, role: str, teacher_name: str | None = None) -> None:
    """Change the role; without a name the stored teacher name is kept."""
    values = {"role": role}
    if teacher_name is not None:
        values["teacher_name"] = teacher_name
    db.execute(update(User).where(User.id == user_id).values(values))
