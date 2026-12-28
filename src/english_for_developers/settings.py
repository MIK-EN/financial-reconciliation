"""Runtime settings for the HTTP service."""

import os
from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class Settings:
    database_url: str = ""
    expected_origin: str = "http://testserver"
    environment: str = "development"
    session_ttl_days: int = 7
    telegram_client_id: str = ""
    teacher_user_id: str = ""
    redis_url: str = ""

    @classmethod
    def from_env(cls) -> "Settings":
        return cls(
            database_url=os.environ.get("DATABASE_URL", ""),
            expected_origin=os.environ.get("EXPECTED_ORIGIN", "http://testserver"),
            environment=os.environ.get("APP_ENV", "development"),
            telegram_client_id=os.environ.get("TELEGRAM_CLIENT_ID", "").strip(),
            teacher_user_id=os.environ.get("TEACHER_USER_ID", "").strip(),
            redis_url=os.environ.get("REDIS_URL", "").strip(),
        )

    @property
    def session_cookie_name(self) -> str:
        return "__Host-eds_session" if self.environment == "production" else "eds_session_dev"

    @property
    def auth_cookie_name(self) -> str:
        return "__Host-eds_auth" if self.environment == "production" else "eds_auth_dev"
