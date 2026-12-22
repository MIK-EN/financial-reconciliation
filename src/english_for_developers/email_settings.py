"""Settings of the email auth flow, checked once at startup."""

import logging
import os
from collections.abc import Mapping
from dataclasses import dataclass, field
from urllib.parse import urlsplit

from cryptography.fernet import Fernet

from english_for_developers.accounts.email_address import normalize_email

LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
MIN_PEPPER_LENGTH = 32
logger = logging.getLogger("english_for_developers.auth")


@dataclass(frozen=True, slots=True)
class EmailSettings:
    enabled: bool = False
    smtp_host: str = ""
    smtp_port: int = 0
    smtp_tls: str = ""
    smtp_user: str = ""
    smtp_password: str = field(default="", repr=False)
    mail_from: str = ""
    daily_cap: int = 0
    public_base_url: str = ""
    # Sign-in limits need the pepper even while the flag is off.
    auth_pepper: str = field(default="", repr=False)
    outbox_key: str = field(default="", repr=False)

    @classmethod
    def from_env(cls, environ: Mapping[str, str] | None = None) -> "EmailSettings":
        """Read the settings; raise ValueError naming the variable, never its value.

        With the flag off nothing is required: complete mail settings are still
        returned so the queue drains and issued links keep working, and unusable
        ones are ignored with a warning.
        """
        env = os.environ if environ is None else environ
        flag = env.get("EMAIL_AUTH_ENABLED", "").strip().lower()
        if flag not in {"", "true", "false"}:
            raise ValueError("EMAIL_AUTH_ENABLED must be true or false")
        if flag == "true":
            return cls._read(env, enabled=True)
        pepper_only = cls(auth_pepper=env.get("AUTH_PEPPER", "").strip())
        if not env.get("SMTP_HOST", "").strip():
            return pepper_only
        try:
            return cls._read(env, enabled=False)
        except ValueError as error:
            logger.warning("mail settings are ignored: %s", error)
            return pepper_only

    @classmethod
    def _read(cls, env: Mapping[str, str], *, enabled: bool) -> "EmailSettings":
        def get(name: str) -> str:
            return env.get(name, "").strip()

        def required(name: str) -> str:
            if not (value := get(name)):
                raise ValueError(f"{name} is required for email auth")
            return value

        def number(name: str, maximum: int) -> int:
            value = required(name)
            if not (value.isascii() and value.isdigit() and 0 < int(value) <= maximum):
                raise ValueError(f"{name} must be a number from 1 to {maximum}")
            return int(value)

        host = required("SMTP_HOST")
        tls = required("SMTP_TLS")
        if tls not in {"starttls", "ssl", "none"}:
            raise ValueError("SMTP_TLS must be starttls, ssl or none")
        if tls == "none" and host not in LOOPBACK_HOSTS:
            raise ValueError("SMTP_TLS=none is allowed only for a loopback SMTP_HOST")
        user, password = get("SMTP_USER"), env.get("SMTP_PASSWORD", "")
        if bool(user) != bool(password):
            raise ValueError("SMTP_USER and SMTP_PASSWORD must be set together")

        pepper = required("AUTH_PEPPER") if enabled else get("AUTH_PEPPER")
        if enabled and len(pepper) < MIN_PEPPER_LENGTH:
            raise ValueError(f"AUTH_PEPPER must be at least {MIN_PEPPER_LENGTH} characters")
        key = required("OUTBOX_KEY")
        try:
            Fernet(key)
        except ValueError:
            raise ValueError("OUTBOX_KEY must be a Fernet key") from None

        return cls(
            enabled=enabled,
            smtp_host=host,
            smtp_port=number("SMTP_PORT", 65535),
            smtp_tls=tls,
            smtp_user=user,
            smtp_password=password,
            mail_from=_sender(required("MAIL_FROM")),
            daily_cap=number("MAIL_DAILY_CAP", 1_000_000),
            public_base_url=_base_url(required("PUBLIC_BASE_URL")),
            auth_pepper=pepper,
            outbox_key=key,
        )


def _base_url(value: str) -> str:
    """Links in letters are built only from this URL."""
    error = ValueError(
        "PUBLIC_BASE_URL must be an https URL (http only for loopback) "
        "without credentials, query or fragment"
    )
    # Even an empty "?" or "#" would swallow the path appended to the link.
    if not value.isprintable() or any(char in value for char in " ?#@"):
        raise error
    try:
        url = urlsplit(value)
        _ = url.port  # raises for a non-numeric or out-of-range port
    except ValueError:
        raise error from None
    secure = url.scheme == "https" or (url.scheme == "http" and url.hostname in LOOPBACK_HOSTS)
    if not secure or not url.hostname:
        raise error
    return value.rstrip("/")


def _sender(value: str) -> str:
    """`a@b.tld` or `Name <a@b.tld>`; a header cannot carry line breaks."""
    name, bracket, rest = value.partition("<")
    address = rest.removesuffix(">") if bracket else name
    try:
        # The exact text is checked: parseaddr() would repair typos silently.
        if not value.isprintable() or (bracket and not rest.endswith(">")):
            raise ValueError
        normalize_email(address)
    except ValueError:
        raise ValueError("MAIL_FROM must be an address or `Name <address>`") from None
    return value
