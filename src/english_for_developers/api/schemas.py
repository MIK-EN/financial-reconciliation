"""Public DTOs for the browser session API."""

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from english_for_developers.accounts.email_address import normalize_email
from english_for_developers.accounts.passwords import normalize_username


class EmptyBody(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class TelegramNonceResponse(BaseModel):
    nonce: str
    client_id: str


class TelegramSignInRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    id_token: str = Field(min_length=1, max_length=8192, repr=False)
    run_id: UUID | None = None


class BrowserSessionResponse(BaseModel):
    session_id: UUID
    session_type: str
    csrf_token: str
    expires_at: datetime


class AccountContext(BaseModel):
    user_id: UUID
    username: str | None
    email: str | None = None
    csrf_token: str
    current_run_id: UUID | None
    expires_at: datetime


class PendingRegistrationState(BaseModel):
    """No address: the answer is the same for a free and a taken one."""

    expires_at: datetime
    resend_at: datetime
    # Seconds, so that the countdown does not depend on the client's clock.
    resend_after: int


class BrowserContextResponse(BaseModel):
    anonymous_session_id: UUID | None = None
    csrf_token: str | None = None
    saved_run_ids: list[UUID] = []
    anonymous_run_id: UUID | None = None
    account: AccountContext | None = None
    pending_registration: PendingRegistrationState | None = None
    # The frontend shows the email forms only when the server accepts them.
    email_auth_enabled: bool = False


class SegmentResponse(BaseModel):
    text: str
    word_id: str | None


class ActiveStepResponse(BaseModel):
    id: UUID
    ordinal: int
    text_id: str
    segments: list[SegmentResponse]


class ActiveRunResponse(BaseModel):
    id: UUID
    status: str = "active"
    revision: int
    bundle_version: str
    expires_at: datetime
    step: ActiveStepResponse


class CompletedRunResponse(BaseModel):
    id: UUID
    status: Literal["completed"] = "completed"
    revision: int
    bundle_version: str
    expires_at: datetime
    recommended_level: str
    selected_level: str
    reason_code: str
    explanation: str
    saved_to_account: bool


class SelectionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    selected_level: Literal["foundations", "basic_docs", "confident_reading", "complex_texts"]
    expected_revision: int


class ClaimRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    expected_revision: int = Field(strict=True)


class AnswerRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    step_id: UUID
    mode: Literal["all_known", "unknown_words"]
    word_ids: list[str]
    content_version: str


class LoginRequest(BaseModel):
    """`identifier` is an email or a username; `username` serves tabs opened earlier."""

    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    identifier: str | None = Field(default=None, max_length=320, repr=False)
    username: str | None = None
    password: str = Field(min_length=15, max_length=128, repr=False)

    @field_validator("username")
    @classmethod
    def validate_username(cls, value: str | None) -> str | None:
        return None if value is None else normalize_username(value)

    @field_validator("identifier")
    @classmethod
    def validate_identifier(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return normalize_email(value) if "@" in value else normalize_username(value)

    @model_validator(mode="after")
    def require_one_name(self) -> "LoginRequest":
        if (self.identifier is None) == (self.username is None):
            raise ValueError("send either identifier or username")
        return self

    @property
    def login_name(self) -> str:
        name = self.identifier or self.username
        assert name is not None  # Guaranteed by require_one_name.
        return name


class RegistrationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    username: str
    password: str = Field(min_length=15, max_length=128, repr=False)
    run_id: UUID

    @field_validator("username")
    @classmethod
    def validate_username(cls, value: str) -> str:
        return normalize_username(value)
