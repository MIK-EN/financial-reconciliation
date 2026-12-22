"""Email sign-up endpoints."""

from uuid import UUID

from fastapi import APIRouter, Depends, Header, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from english_for_developers.accounts import registration, registration_confirm
from english_for_developers.accounts.pending import CODE_TTL, RESEND_COOLDOWN
from english_for_developers.accounts.sessions import session_cookie_options
from english_for_developers.api.auth import require_allowed_origin
from english_for_developers.api.dependencies import get_db, get_email_settings, get_settings
from english_for_developers.api.errors import ApiError
from english_for_developers.api.schemas import AccountContext, EmptyBody
from english_for_developers.email_settings import EmailSettings
from english_for_developers.settings import Settings

router = APIRouter(prefix="/api/v1/auth/register")


class RegisterStartRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    email: str = Field(min_length=1, max_length=320, repr=False)
    password: str = Field(min_length=15, max_length=128, repr=False)
    run_id: UUID | None = None


class RegisterConfirmRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    code: str = Field(pattern=r"^[0-9]{6}$", repr=False)


class CodeSentResponse(BaseModel):
    expires_in: int = int(CODE_TTL.total_seconds())
    resend_after: int = int(RESEND_COOLDOWN.total_seconds())


def _origin_checked(
    origin: str | None = Header(default=None),
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> Settings:
    require_allowed_origin(origin, settings.expected_origin)
    return settings


def _enabled(
    _settings: Settings = Depends(_origin_checked),  # noqa: B008
    mail: EmailSettings = Depends(get_email_settings),  # noqa: B008
) -> EmailSettings:
    if not mail.enabled:
        raise ApiError(404, "email_auth_disabled", "Email sign-up is disabled")
    return mail


def _client_host(request: Request) -> str:
    # uvicorn --proxy-headers puts the address nginx saw here.
    return request.client.host if request.client else "unknown"


@router.post("/start", response_model=CodeSentResponse, status_code=202)
def start_registration(
    body: RegisterStartRequest,
    request: Request,
    mail: EmailSettings = Depends(_enabled),  # noqa: B008
    csrf_token: str | None = Header(default=None, alias="X-CSRF-Token"),
    settings: Settings = Depends(get_settings),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> CodeSentResponse:
    registration.start(
        db,
        mail,
        email=body.email,
        password=body.password,
        run_id=body.run_id,
        guest_token=request.cookies.get(settings.session_cookie_name),
        auth_token=request.cookies.get(settings.auth_cookie_name),
        csrf_token=csrf_token,
        client_host=_client_host(request),
    )
    return CodeSentResponse()


@router.post("/resend", response_model=CodeSentResponse, status_code=202)
def resend_code(
    body: EmptyBody,
    request: Request,
    mail: EmailSettings = Depends(_enabled),  # noqa: B008
    csrf_token: str | None = Header(default=None, alias="X-CSRF-Token"),
    settings: Settings = Depends(get_settings),  # noqa: B008
    db: Session = Depends(get_db),  # noqa: B008
) -> CodeSentResponse:
    registration.resend(
        db,
        mail,
        guest_token=request.cookies.get(settings.session_cookie_name),
        auth_token=request.cookies.get(settings.auth_cookie_name),
        csrf_token=csrf_token,
        client_host=_client_host(request),
    )
    return CodeSentResponse()


# Stays available with the flag off: codes already sent must still work.
@router.post("/confirm", response_model=AccountContext, status_code=201)
def confirm_registration(
    body: RegisterConfirmRequest,
    request: Request,
    response: Response,
    settings: Settings = Depends(_origin_checked),  # noqa: B008
    mail: EmailSettings = Depends(get_email_settings),  # noqa: B008
    csrf_token: str | None = Header(default=None, alias="X-CSRF-Token"),
    db: Session = Depends(get_db),  # noqa: B008
) -> AccountContext:
    context, token = registration_confirm.confirm(
        db,
        mail,
        code=body.code,
        guest_token=request.cookies.get(settings.session_cookie_name),
        auth_token=request.cookies.get(settings.auth_cookie_name),
        csrf_token=csrf_token,
        ttl_days=settings.session_ttl_days,
    )
    options = session_cookie_options(settings)
    options["key"] = settings.auth_cookie_name
    response.set_cookie(value=token, **options)  # The transaction has committed.
    return context
