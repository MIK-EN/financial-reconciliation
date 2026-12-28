"""Import of an article by URL with SSRF protection (decision D5).

The host is resolved once per hop, every answer is checked, and the request goes
to the verified IP while Host and SNI keep the original name. The download
happens outside any database session (D9); at most two imports run at a time
per process (D20).
"""

from __future__ import annotations

import ipaddress
import socket
import threading
import time
from dataclasses import dataclass
from urllib.parse import urljoin

import httpx
import trafilatura
from trafilatura.meta import reset_caches
from trafilatura.utils import decode_file, handle_compressed_file

MAX_BODY_BYTES = 2 * 1024 * 1024
# Parsing memory and time grow with the number of tags and attributes, not only
# with the size: 2 MB of tiny tags took 430 MB and 110 s.
MAX_MARKUP = 100_000
MAX_REDIRECTS = 3
REQUEST_TIMEOUT = 10.0
TOTAL_DEADLINE = 15.0
MAX_CONCURRENT_IMPORTS = 2
ALLOWED_PORTS = {"http": 80, "https": 443}
REDIRECT_STATUSES = {301, 302, 303, 307, 308}

_SLOTS = threading.BoundedSemaphore(MAX_CONCURRENT_IMPORTS)
_NAT64 = ipaddress.ip_network("64:ff9b::/96")
_LEGACY_V6 = [
    ipaddress.ip_network(net) for net in ("::/96", "::ffff:0:0:0/96", "fec0::/10")
]  # IPv4-compatible, SIIT, site-local
_MESSAGES = {
    "invalid_url": (422, "Недопустимый адрес"),
    "too_many_redirects": (422, "Слишком много перенаправлений"),
    "not_html": (422, "Это не веб-страница (нужен HTML)"),
    "too_large": (422, "Страница слишком большая"),
    "no_text": (422, "Не удалось извлечь текст страницы"),
    "fetch_failed": (502, "Не удалось загрузить страницу"),
    "fetch_timeout": (504, "Страница слишком долго отвечает"),
    "import_busy": (503, "Попробуйте через минуту или вставьте текст"),
}


class FetchError(Exception):
    """Public failure: only a stable code and a message that is safe to show."""

    def __init__(self, code: str) -> None:
        self.code = code
        self.status_code, self.message = _MESSAGES[code]
        super().__init__(code)


@dataclass(frozen=True, slots=True)
class FetchedPage:
    body: bytes
    final_url: str


def _monotonic() -> float:
    return time.monotonic()


def _resolve(host: str) -> list[str]:
    infos = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
    return [str(info[4][0]) for info in infos]


def _transport() -> httpx.BaseTransport:
    return httpx.HTTPTransport()


def _is_public(address: str) -> bool:
    try:
        ip = ipaddress.ip_address(address.split("%", 1)[0])
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.ipv4_mapped is not None:
            ip = ip.ipv4_mapped
        elif ip in _NAT64:
            ip = ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF)
        elif any(ip in net for net in _LEGACY_V6):
            return False
    return ip.is_global and not ip.is_multicast


def _valid_hostname(host: str) -> bool:
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        pass
    name = host[:-1] if host.endswith(".") else host
    labels = name.split(".")
    return 0 < len(name) <= 253 and all(0 < len(label) <= 63 for label in labels)


def _resolve_within(host: str, timeout: float) -> list[str]:
    """Run the blocking lookup in a daemon thread and give up after `timeout`."""
    outcome: list[list[str] | BaseException] = []

    def work() -> None:
        try:
            outcome.append(_resolve(host))
        except BaseException as exc:  # noqa: BLE001 - re-raised in the caller thread
            outcome.append(exc)

    thread = threading.Thread(target=work, daemon=True)
    thread.start()
    thread.join(max(timeout, 0))
    if not outcome:
        raise FetchError("fetch_timeout")
    if isinstance(outcome[0], BaseException):
        raise outcome[0]
    return outcome[0]


def check_url_form(url: str) -> tuple[httpx.URL, str]:
    """Validate the URL without the network and return (parsed URL, host)."""
    try:
        parsed = httpx.URL(url)
    except (httpx.InvalidURL, ValueError):
        raise FetchError("invalid_url") from None
    try:
        host = parsed.raw_host.decode("ascii")
    except UnicodeError:
        raise FetchError("invalid_url") from None
    default_port = ALLOWED_PORTS.get(parsed.scheme)
    if default_port is None or not _valid_hostname(host) or parsed.userinfo:
        raise FetchError("invalid_url")
    if parsed.port not in (None, 80, 443):
        raise FetchError("invalid_url")
    return parsed, host


def _checked_target(url: str, deadline: float) -> tuple[httpx.URL, str, str]:
    """Validate the URL and return (url pinned to a verified IP, host header, sni host)."""
    parsed, host = check_url_form(url)
    try:
        addresses = _resolve_within(host, deadline - _monotonic())
    except (OSError, UnicodeError):
        raise FetchError("fetch_failed") from None
    if not addresses or not all(_is_public(address) for address in addresses):
        raise FetchError("invalid_url")
    host_header = f"[{host}]" if ":" in host else host
    if parsed.port is not None:
        host_header = f"{host_header}:{parsed.port}"
    return parsed.copy_with(host=addresses[0]), host_header, host


def fetch_html(url: str) -> FetchedPage:
    deadline = _monotonic() + TOTAL_DEADLINE
    current = url
    for hop in range(MAX_REDIRECTS + 1):
        if deadline - _monotonic() <= 0:
            raise FetchError("fetch_timeout")
        pinned, host_header, sni_host = _checked_target(current, deadline)
        remaining = deadline - _monotonic()
        if remaining <= 0:
            raise FetchError("fetch_timeout")
        response = _request(
            pinned, host_header, sni_host, min(REQUEST_TIMEOUT, remaining), deadline
        )
        if isinstance(response, bytes):
            return FetchedPage(response, current)
        if hop == MAX_REDIRECTS:
            raise FetchError("too_many_redirects")
        current = urljoin(current, response)
    raise FetchError("too_many_redirects")  # pragma: no cover


def _request(
    pinned: httpx.URL, host_header: str, sni_host: str, timeout: float, deadline: float
) -> bytes | str:
    """Return the body, or the Location of a redirect."""
    try:
        with httpx.Client(transport=_transport(), trust_env=False, timeout=timeout) as client:
            request = client.build_request(
                "GET",
                pinned,
                headers={"Host": host_header, "Accept": "text/html", "Accept-Encoding": "identity"},
                extensions={"sni_hostname": sni_host},
            )
            response = client.send(request, stream=True)
            try:
                if response.status_code in REDIRECT_STATUSES:
                    location = response.headers.get("Location")
                    if not location:
                        raise FetchError("fetch_failed")
                    return str(location)
                if response.status_code != 200:
                    raise FetchError("fetch_failed")
                content_type = response.headers.get("Content-Type", "").split(";")[0].strip()
                if content_type.lower() != "text/html":
                    raise FetchError("not_html")
                if response.headers.get("Content-Encoding", "identity").lower() != "identity":
                    raise FetchError("fetch_failed")
                declared = response.headers.get("Content-Length", "")
                if declared.isdigit() and int(declared) > MAX_BODY_BYTES:
                    raise FetchError("too_large")
                body = bytearray()
                for chunk in response.iter_bytes():
                    body += chunk
                    if len(body) > MAX_BODY_BYTES:
                        raise FetchError("too_large")
                    if _monotonic() > deadline:
                        raise FetchError("fetch_timeout")
                return bytes(body)
            finally:
                response.close()
    except httpx.TimeoutException:
        raise FetchError("fetch_timeout") from None
    except httpx.HTTPError:
        raise FetchError("fetch_failed") from None


def extract_article(body: bytes) -> tuple[str, str]:
    """Return (title, main text) with paragraphs separated by blank lines."""
    # trafilatura unpacks a compressed body by its first bytes, whatever the
    # headers say, and the limits below must not be counted on packed bytes.
    if handle_compressed_file(body) != body:
        raise FetchError("not_html")
    # Counted after decoding: in EBCDIC "<" is not the byte 0x3C.
    decoded = decode_file(body)
    if decoded.count("<") > MAX_MARKUP or decoded.count("=") > MAX_MARKUP:
        raise FetchError("too_large")
    try:
        text = trafilatura.extract(body, include_comments=False, include_tables=False)
        metadata = trafilatura.extract_metadata(body)
        title = (metadata.title or "") if metadata else ""
    finally:
        reset_caches()
    if not text or not text.strip():
        raise FetchError("no_text")
    return title.strip(), text.replace("\n", "\n\n")


def import_from_url(url: str) -> tuple[str, str]:
    """Download and extract one page. Returns (title, text)."""
    if not _SLOTS.acquire(blocking=False):
        raise FetchError("import_busy")
    try:
        return extract_article(fetch_html(url).body)
    finally:
        _SLOTS.release()
