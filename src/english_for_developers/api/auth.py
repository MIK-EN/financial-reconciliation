"""Shared request authentication helpers for API routers."""

from datetime import datetime
from uuid import UUID

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from english_for_developers.accounts.sessions import (
    hash_session_token,
    require_csrf_token,
    require_origin,
)
from english_for_developers.api.errors import ApiError
from english_for_developers.settings import Settings
from english_for_developers.storage.models import BrowserSession


def require_allowed_origin(origin: str | None, expected_origin: str) -> None:
    try:
        require_origin(origin, expected_origin)
    except ValueError as exc:
        raise ApiError(403, "origin_not_allowed", "Request origin is not allowed") from exc


def require_matching_csrf(csrf_token: str | None, expected_token: str) -> None:
    try:
        require_csrf_token(csrf_token, expected_token)
    except ValueError as exc:
        raise ApiError(403, "csrf_not_allowed", "CSRF token is invalid") from exc


def active_auth_session(db: Session, token: str | None, now: datetime) -> BrowserSession | None:
    if not token or not token.isascii():
        return None
    session = db.scalar(
        select(BrowserSession).where(BrowserSession.token_hash == hash_session_token(token))
    )
    if (
        session is None
        or session.kind != "authenticated"
        or session.revoked_at is not None
        or session.expires_at <= now
    ):
        return None
    return session


def _auth_session(
    db: Session, request: Request, settings: Settings, now: datetime
) -> BrowserSession:
    auth = active_auth_session(db, request.cookies.get(settings.auth_cookie_name), now)
    if auth is None or auth.user_id is None:
        raise ApiError(401, "authentication_required", "Authentication is required")
    return auth


def current_user_id(db: Session, request: Request, settings: Settings, now: datetime) -> UUID:
    """Return the signed-in user id or raise 401."""
    user_id = _auth_session(db, request, settings, now).user_id
    assert user_id is not None
    return user_id


def mutation_user_id(
    db: Session,
    request: Request,
    settings: Settings,
    now: datetime,
    origin: str | None,
    csrf_token: str | None,
) -> UUID:
    """Check Origin, session and CSRF for a state-changing request; return the user id."""
    require_allowed_origin(origin, settings.expected_origin)
    auth = _auth_session(db, request, settings, now)
    require_matching_csrf(csrf_token, auth.csrf_secret)
    assert auth.user_id is not None
    return auth.user_id
