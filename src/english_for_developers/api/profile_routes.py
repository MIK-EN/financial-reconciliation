"""The signed-in account's role and student code."""

from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from english_for_developers.accounts.roles import ensure_student_code
from english_for_developers.api.account_routes import require_account
from english_for_developers.api.dependencies import get_db, get_now, get_settings
from english_for_developers.settings import Settings
from english_for_developers.storage.models import User

router = APIRouter(prefix="/api/v1/account", tags=["account"])


class AccountProfile(BaseModel):
    role: Literal["student", "teacher"]
    student_code: str


@router.get("/profile", response_model=AccountProfile)
def get_profile(
    request: Request,
    db: Session = Depends(get_db),  # noqa: B008
    now: datetime = Depends(get_now),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> AccountProfile:
    with db.begin():
        auth = require_account(request, db, settings, now)
        assert auth.user_id is not None
        code = ensure_student_code(db, auth.user_id)
        role = db.scalar(select(User.role).where(User.id == auth.user_id))
        return AccountProfile.model_validate({"role": role, "student_code": code})
