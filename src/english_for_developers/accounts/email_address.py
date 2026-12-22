"""The one normalization used for uniqueness, sign-in, limits and the SMTP recipient."""

import re

MAX_ADDRESS_LENGTH = 254
MAX_LOCAL_LENGTH = 64
# Dot-separated RFC 5322 atoms without quotes: anything else can change the
# meaning of a mail header (":" and "[" select a different recipient).
_ATOM = r"[a-z0-9!#$%&*+\-/=?^_{|}~]+"
_LOCAL = re.compile(rf"{_ATOM}(?:\.{_ATOM})*")
_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")


def normalize_email(raw: str) -> str:
    """Return the lower-case address; raise ValueError without echoing the input.

    Only ASCII domains are accepted (punycode included): no IDNA dependency.
    """
    address = raw.strip()
    # Check ASCII before lower(): some non-ASCII letters lower-case into ASCII.
    if address.isascii() and len(address) <= MAX_ADDRESS_LENGTH:
        local, separator, domain = address.lower().partition("@")
        labels = domain.split(".")
        if (
            separator
            and len(local) <= MAX_LOCAL_LENGTH
            and _LOCAL.fullmatch(local)
            # "=?" opens a MIME encoded word: the header would name another address.
            and "=?" not in local
            and len(labels) > 1
            and all(_LABEL.fullmatch(label) for label in labels)
            and not labels[-1].isdigit()
        ):
            return f"{local}@{domain}"
    raise ValueError("Unsupported email address")
