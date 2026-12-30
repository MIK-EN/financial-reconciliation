"""Teacher role check shared by the routes of the teacher cabinet."""

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from english_for_developers.accounts.roles import TEACHER
from english_for_developers.api.errors import ApiError
from english_for_developers.storage.models import User


def require_teacher(db: Session, user_id: UUID, *, lock: bool = False) -> None:
    """Read the role from the database or raise 403.

    With `lock` the teacher's row stays locked until commit, so a count made
    afterwards cannot be outrun by a parallel request of the same teacher.
    """
    query = select(User.role).where(User.id == user_id)
    if lock:
        # NO KEY UPDATE: foreign keys pointing at this account are not blocked.
        query = query.with_for_update(key_share=True)
    if db.scalar(query) != TEACHER:
        raise ApiError(403, "teacher_required", "Only a teacher can do this")
