"""HMAC of guessable values (codes, addresses, IPs) with the server pepper."""

import hmac
from hashlib import sha256


def keyed_hash(pepper: str, purpose: str, value: str) -> str:
    """Hex HMAC-SHA256; `purpose` keeps equal values of different uses apart."""
    if not pepper:
        raise ValueError("AUTH_PEPPER is not set")
    return hmac.new(pepper.encode(), f"{purpose}\0{value}".encode(), sha256).hexdigest()
