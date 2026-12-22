"""Adding an email to a signed-in account."""

from fastapi import APIRouter, Depends, Header, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from english_for_developers.accounts import add_email
from english_for_developers.api.dependencies import get_db, get_email_settings, get_settings
from english_for_developers.api.registration_routes import (
    CodeSentResponse,
    RegisterConfirmRequest,
    _client_host,
    _enabled,
    _origin_checked,
)
from english_for_developers.email_settings import EmailSettings
from english_for_developers.settings import Settings

router = APIRouter(prefix="/api/v1/account/email", tags=["account"])


class AddEmailRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    email: str = Field(min_length=1, max_length=320, repr=False)


class EmailAddedResponse(BaseModel):
    email: str


@router.post("/start", response_model=CodeSentResponse, status_code=202)
def start_adding_email(
    body: AddEmailRequest,
    request: Request,
    mail: EmailSettings = Depends(_enabled),  # noqa: B008
    csrf_token: str | None = Header(default=None, alias="X-CSRF-Token"),
    settings: Settings = Depends(get_settings),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> CodeSentResponse:
    add_email.start(
        db,
        mail,
        email=body.email,
        auth_token=request.cookies.get(settings.auth_cookie_name),
        csrf_token=csrf_token,
        client_host=_client_host(request),
    )
    return CodeSentResponse()


# Stays available with the flag off: codes already sent must still work.
@router.post("/confirm", response_model=EmailAddedResponse)
def confirm_adding_email(
    body: RegisterConfirmRequest,
    request: Request,
    settings: Settings = Depends(_origin_checked),  # noqa: B008
    mail: EmailSettings = Depends(get_email_settings),  # noqa: B008
    csrf_token: str | None = Header(default=None, alias="X-CSRF-Token"),
    db: Session = Depends(get_db),  # noqa: B008
) -> EmailAddedResponse:
    email = add_email.confirm(
        db,
        mail,
        code=body.code,
        auth_token=request.cookies.get(settings.auth_cookie_name),
        csrf_token=csrf_token,
    )
    return EmailAddedResponse(email=email)
