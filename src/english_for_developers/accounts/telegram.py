"""Verify Telegram Login ID tokens and extract their subject and nonce."""

import json
import logging
import os
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx
import jwt
from jwt import PyJWKClient

TELEGRAM_ISSUER = "https://oauth.telegram.org"
TELEGRAM_JWKS_URL = "https://oauth.telegram.org/.well-known/jwks.json"
MAX_ID_TOKEN_LENGTH = 8192
MAX_CLAIM_LENGTH = 128

KeyResolver = Callable[[str], Any]

_INVALID_TOKEN_MESSAGE = "Telegram token is invalid"
_logger = logging.getLogger(__name__)


class TelegramTokenInvalid(Exception):
    """The Telegram ID token is invalid."""


class TelegramUnavailable(Exception):
    """The Telegram signing keys could not be fetched."""


@dataclass(frozen=True, slots=True)
class TelegramClaims:
    subject: str
    nonce: str


class TelegramJWKClient(PyJWKClient):
    """Use a transport that decodes Telegram's gzip-encoded JWKS responses."""

    def fetch_data(self) -> dict[str, Any]:
        snapshot = os.environ.get("TELEGRAM_JWKS_FILE")
        if snapshot:
            try:
                with Path(snapshot).open("rb") as stream:
                    age = time.time() - os.fstat(stream.fileno()).st_mtime
                    if 0 <= age < 6 * 3600:
                        payload = json.load(stream)
                        if isinstance(payload, dict) and payload.get("keys"):
                            return payload
            except (OSError, ValueError):
                pass  # The official endpoint remains the fallback.
        try:
            response = httpx.get(self.uri, timeout=self.timeout)
            response.raise_for_status()
            payload = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise jwt.PyJWKClientConnectionError("Could not read Telegram signing keys") from exc
        if not isinstance(payload, dict) or not isinstance(payload.get("keys"), list):
            raise jwt.PyJWKClientConnectionError("Invalid Telegram key set")
        return payload


def make_jwks_resolver(url: str = TELEGRAM_JWKS_URL, timeout: float = 5.0) -> KeyResolver:
    # Re-read delivered keys within a minute of rotation or expiry.
    lifespan = 60 if os.environ.get("TELEGRAM_JWKS_FILE") else 3600
    client = TelegramJWKClient(url, cache_keys=False, lifespan=lifespan, timeout=timeout)

    def resolve(token: str) -> Any:
        return client.get_signing_key_from_jwt(token).key

    return resolve


class TelegramTokenVerifier:
    def __init__(self, client_id: str, key_resolver: KeyResolver, leeway_seconds: int = 30) -> None:
        self._client_id = client_id
        self._key_resolver = key_resolver
        self._leeway_seconds = leeway_seconds

    def verify(self, id_token: str, now: datetime) -> TelegramClaims:
        if len(id_token) > MAX_ID_TOKEN_LENGTH or not id_token.isascii():
            raise TelegramTokenInvalid(_INVALID_TOKEN_MESSAGE)

        try:
            key = self._key_resolver(id_token)
        except jwt.PyJWKClientConnectionError as exc:
            cause = exc.__cause__
            reason = cause
            while reason is not None and reason.__cause__ is not None:
                reason = reason.__cause__
            status = (
                cause.response.status_code if isinstance(cause, httpx.HTTPStatusError) else None
            )
            # Exception text/tracebacks can contain proxy credentials or tokens.
            # Only emit types and the numeric HTTP status from the network layer.
            _logger.warning(
                "telegram_jwks_unavailable error_type=%s cause_type=%s "
                "reason_type=%s http_status=%s",
                type(exc).__name__,
                type(cause).__name__ if cause is not None else "-",
                type(reason).__name__ if reason is not None else "-",
                status if status is not None else "-",
            )
            raise TelegramUnavailable("Telegram signing keys are unavailable") from None
        except jwt.PyJWTError:
            raise TelegramTokenInvalid(_INVALID_TOKEN_MESSAGE) from None

        try:
            claims = jwt.decode(
                id_token,
                key,
                algorithms=["RS256"],
                audience=self._client_id,
                issuer=TELEGRAM_ISSUER,
                options={
                    "require": ["iss", "aud", "sub", "exp", "iat", "nonce"],
                    "verify_exp": False,
                    "verify_iat": False,
                    "verify_nbf": False,
                },
            )
        except jwt.PyJWTError:
            raise TelegramTokenInvalid(_INVALID_TOKEN_MESSAGE) from None

        exp = claims["exp"]
        iat = claims["iat"]
        if not isinstance(exp, int) or isinstance(exp, bool):
            raise TelegramTokenInvalid(_INVALID_TOKEN_MESSAGE)
        if not isinstance(iat, int) or isinstance(iat, bool):
            raise TelegramTokenInvalid(_INVALID_TOKEN_MESSAGE)

        now_ts = int(now.timestamp())
        if now_ts > exp + self._leeway_seconds or iat > now_ts + self._leeway_seconds:
            raise TelegramTokenInvalid(_INVALID_TOKEN_MESSAGE)

        subject = claims["sub"]
        nonce = claims["nonce"]
        if not isinstance(subject, str) or not 1 <= len(subject) <= MAX_CLAIM_LENGTH:
            raise TelegramTokenInvalid(_INVALID_TOKEN_MESSAGE)
        if not isinstance(nonce, str) or not 1 <= len(nonce) <= MAX_CLAIM_LENGTH:
            raise TelegramTokenInvalid(_INVALID_TOKEN_MESSAGE)

        return TelegramClaims(subject=subject, nonce=nonce)
