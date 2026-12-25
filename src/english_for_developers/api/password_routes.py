"""Forgotten and reset passwords. Origin only: the link may open in a clean browser."""

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from english_for_developers.accounts import password_reset
from english_for_developers.api.dependencies import get_db, get_email_settings
from english_for_developers.api.registration_routes import _client_host, _enabled, _origin_checked
from english_for_developers.email_settings import EmailSettings
from english_for_developers.settings import Settings

router = APIRouter(prefix="/api/v1/auth/password")


class ForgotRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    email: str = Field(min_length=1, max_length=320, repr=False)


class ResetRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    token: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_-]+$", repr=False)
    password: str = Field(min_length=15, max_length=128, repr=False)


@router.post("/forgot", status_code=202)
def forgot_password(
    body: ForgotRequest,
    request: Request,
    mail: EmailSettings = Depends(_enabled),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> Response:
    password_reset.forgot(db, mail, email=body.email, client_host=_client_host(request))
    return Response(status_code=202)


# Stays available with the flag off: links already sent must still work.
@router.post("/reset", status_code=204)
def reset_password(
    body: ResetRequest,
    settings: Settings = Depends(_origin_checked),  # noqa: B008
    mail: EmailSettings = Depends(get_email_settings),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> Response:
    password_reset.reset_password(
        db, mail, token=body.token, password=body.password, redis_url=settings.redis_url
    )
    return Response(status_code=204)
