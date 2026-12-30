"""FastAPI application factory for the English onboarding service."""

import logging
from collections.abc import Awaitable, Callable
from time import perf_counter
from uuid import uuid4

from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy.exc import DBAPIError

from english_for_developers.accounts.passwords import HashingBusy
from english_for_developers.api.account_email_routes import router as account_email_router
from english_for_developers.api.account_routes import router as account_router
from english_for_developers.api.auth_routes import router as auth_router
from english_for_developers.api.browser_routes import router as browser_router
from english_for_developers.api.errors import ApiError
from english_for_developers.api.health_routes import router as health_router
from english_for_developers.api.import_routes import router as import_router
from english_for_developers.api.learning_routes import router as learning_router
from english_for_developers.api.password_routes import router as password_router
from english_for_developers.api.profile_routes import router as profile_router
from english_for_developers.api.reader_routes import router as reader_router
from english_for_developers.api.registration_routes import router as registration_router
from english_for_developers.api.request_logging import configure_request_logging, log_request
from english_for_developers.api.teacher_cards_routes import router as teacher_cards_router
from english_for_developers.api.teacher_links_routes import router as teacher_links_router
from english_for_developers.api.teacher_students_routes import router as teacher_students_router
from english_for_developers.api.textbook_routes import router as textbook_router
from english_for_developers.api.trainer_routes import router as trainer_router
from english_for_developers.email_settings import EmailSettings
from english_for_developers.reader.text import MAX_TEXT_BYTES

MAX_JSON_BODY_BYTES = 16 * 1024
# Only these two routes carry an article; nginx raises its limit for the same paths.
LARGE_BODY_ROUTES = {
    ("POST", "/api/v1/reader/extract"),
    ("POST", "/api/v1/reader/documents"),
}


def _body_limit(request: Request) -> int:
    if (request.method, request.url.path) in LARGE_BODY_ROUTES:
        return MAX_TEXT_BYTES
    return MAX_JSON_BODY_BYTES


def _requires_no_store(request: Request) -> bool:
    return (
        request.url.path.startswith("/api/v1/account/")
        or (
            request.url.path.startswith("/api/v1/reader/")
            and not request.url.path.startswith("/api/v1/reader/dictionary/")
        )
        or (
            request.url.path.startswith("/api/v1/onboarding/")
            and (
                (request.method == "PUT" and request.url.path.endswith("/selection"))
                or (request.method == "POST" and request.url.path.endswith("/claim"))
            )
        )
        or request.url.path
        in {
            "/api/v1/auth/register",
            "/api/v1/auth/register/start",
            "/api/v1/auth/register/resend",
            "/api/v1/auth/register/confirm",
            "/api/v1/auth/password/forgot",
            "/api/v1/auth/password/reset",
            "/api/v1/auth/login",
            "/api/v1/auth/logout",
            "/api/v1/auth/telegram/nonce",
            "/api/v1/auth/telegram",
        }
    )


def create_app() -> FastAPI:
    """Create the HTTP application with its route dependencies."""
    configure_request_logging()
    # Fail at startup, not on the first letter.
    if not EmailSettings.from_env().auth_pepper:
        logging.getLogger("english_for_developers.auth").warning(
            "AUTH_PEPPER is not set: per-account sign-in limits are off"
        )
    app = FastAPI(title="English for Developers")

    @app.middleware("http")
    async def limit_json_body(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        request_id = uuid4().hex
        request.state.request_id = request_id
        started_at = perf_counter()
        disable_caching = _requires_no_store(request)
        content_type = request.headers.get("content-type", "")
        if request.method in {"POST", "PUT", "PATCH"} and content_type.startswith(
            "application/json"
        ):
            body = await request.body()
            if len(body) > _body_limit(request):
                request.state.error_code = "request_too_large"
                error_response = JSONResponse(
                    status_code=413,
                    content={
                        "code": "request_too_large",
                        "message": "Request body is too large",
                        "request_id": request_id,
                    },
                )
                error_response.headers["X-Request-ID"] = request_id
                if disable_caching:
                    error_response.headers["Cache-Control"] = "no-store"
                log_request(request, status_code=413, started_at=started_at)
                return error_response
        try:
            response = await call_next(request)
        except Exception:
            request.state.error_code = "internal_error"
            log_request(request, status_code=500, started_at=started_at)
            raise
        response.headers["X-Request-ID"] = request_id
        if disable_caching:
            response.headers["Cache-Control"] = "no-store"
        log_request(request, status_code=response.status_code, started_at=started_at)
        return response

    @app.exception_handler(ApiError)
    async def handle_api_error(request: Request, exc: ApiError) -> JSONResponse:
        request.state.error_code = exc.code
        content = {
            "code": exc.code,
            "message": exc.message,
            "request_id": request.state.request_id,
        }
        headers = None
        if exc.retry_after is not None:
            content["retry_after"] = exc.retry_after
            headers = {"Retry-After": str(exc.retry_after)}
        return JSONResponse(status_code=exc.status_code, content=content, headers=headers)

    @app.exception_handler(HashingBusy)
    async def handle_hashing_busy(request: Request, _exc: HashingBusy) -> JSONResponse:
        return await handle_api_error(
            request, ApiError(503, "busy", "The service is busy, try again")
        )

    @app.exception_handler(DBAPIError)
    async def handle_database_error(request: Request, _exc: DBAPIError) -> JSONResponse:
        request.state.error_code = "database_unavailable"
        return JSONResponse(
            status_code=503,
            content={
                "code": "database_unavailable",
                "message": "Database is unavailable",
                "request_id": request.state.request_id,
            },
        )

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(
        request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        safe_errors = [
            {key: error[key] for key in ("type", "loc", "msg") if key in error}
            for error in exc.errors()
        ]
        request.state.error_code = "validation_error"
        return JSONResponse(
            status_code=422,
            content={
                "code": "validation_error",
                "message": "Request validation failed",
                "request_id": request.state.request_id,
                "fields": safe_errors,
            },
        )

    @app.exception_handler(Exception)
    async def handle_unexpected_error(request: Request, _exc: Exception) -> JSONResponse:
        request_id = request.state.request_id
        request.state.error_code = "internal_error"
        response = JSONResponse(
            status_code=500,
            content={
                "code": "internal_error",
                "message": "Internal server error",
                "request_id": request_id,
            },
        )
        response.headers["X-Request-ID"] = request_id
        if _requires_no_store(request):
            response.headers["Cache-Control"] = "no-store"
        return response

    app.include_router(account_router)
    app.include_router(account_email_router)
    app.include_router(profile_router)
    app.include_router(teacher_students_router)
    app.include_router(teacher_links_router)
    app.include_router(teacher_cards_router)
    app.include_router(learning_router)
    app.include_router(auth_router)
    app.include_router(registration_router)
    app.include_router(password_router)
    app.include_router(browser_router)
    app.include_router(health_router)
    app.include_router(trainer_router)
    app.include_router(textbook_router)
    app.include_router(reader_router)
    app.include_router(import_router)
    return app
