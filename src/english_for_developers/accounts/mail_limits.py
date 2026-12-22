"""Quotas of letters a visitor may cause: per recipient and per client address."""

from datetime import datetime, timedelta
from ipaddress import IPv6Address, ip_address, ip_network
from math import ceil

from sqlalchemy.orm import Session

from english_for_developers.accounts.keyed_hash import keyed_hash
from english_for_developers.accounts.throttle import consume
from english_for_developers.api.errors import ApiError
from english_for_developers.email_settings import EmailSettings

MAIL_TO_LIMIT = 3
MAIL_TO_WINDOW = timedelta(hours=1)
MAIL_IP_LIMIT = 20
MAIL_IP_WINDOW = timedelta(days=1)


def too_many(left: timedelta) -> ApiError:
    return ApiError(
        429, "rate_limited", "Too many requests", retry_after=max(1, ceil(left.total_seconds()))
    )


def client_key(host: str) -> str:
    """One IPv6 subscriber owns a whole /64, so it counts as one client."""
    try:
        address = ip_address(host)
    except ValueError:
        return host
    if isinstance(address, IPv6Address):
        if address.ipv4_mapped is not None:
            return str(address.ipv4_mapped)
        return str(ip_network((address, 64), strict=False))
    return host


def count_letter(
    db: Session, settings: EmailSettings, *, email: str, client_host: str, now: datetime
) -> None:
    """Count one letter in the caller's transaction; a refusal rolls everything back.

    Taken and free addresses are counted alike. Always `mail_to`, then `mail_ip`,
    and the daily capacity after both, so parallel requests cannot deadlock.
    """
    for scope, value, limit, window in (
        ("mail_to", email, MAIL_TO_LIMIT, MAIL_TO_WINDOW),
        ("mail_ip", client_key(client_host), MAIL_IP_LIMIT, MAIL_IP_WINDOW),
    ):
        key = keyed_hash(settings.auth_pepper, scope, value)
        left = consume(db, scope, key, limit=limit, window=window, now=now)
        if left is not None:
            raise too_many(left)
