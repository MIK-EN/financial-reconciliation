"""Which board and call links a teacher may store."""

import unicodedata
from urllib.parse import urlsplit

URL_MAX = 2000
# The message never carries the link: a call link holds the meeting password.
_ERROR = "link must be a plain https address"


def check_url(value: str) -> str:
    """Return the link unchanged or raise ValueError."""
    if len(value) > URL_MAX or not value.lower().startswith("https://"):
        raise ValueError(_ERROR)
    # C*: controls, bidi and zero-width marks, lone surrogates. A browser reads
    # a backslash as "/", so another host could hide behind it.
    if any(
        char == "\\" or char.isspace() or unicodedata.category(char).startswith("C")
        for char in value
    ):
        raise ValueError(_ERROR)
    try:
        parts = urlsplit(value)
        parts.port  # noqa: B018  (raises on a port that is not a number)
    except ValueError:
        raise ValueError(_ERROR) from None
    if "@" in parts.netloc or not parts.hostname:
        raise ValueError(_ERROR)
    return value
