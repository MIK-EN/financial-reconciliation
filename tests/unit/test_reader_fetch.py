import httpx
import pytest

from english_for_developers.reader import fetch

PUBLIC_IP = "93.184.216.34"
HTML_HEADERS = {"Content-Type": "text/html; charset=utf-8"}


class Resolver:
    """Counts lookups and returns the configured answers per host."""

    def __init__(self, answers: dict[str, list[str]]) -> None:
        self.answers = answers
        self.calls: list[str] = []

    def __call__(self, host: str) -> list[str]:
        self.calls.append(host)
        return self.answers[host]


@pytest.fixture
def seen() -> list[httpx.Request]:
    return []


def install(monkeypatch, handler, answers=None) -> Resolver:
    resolver = Resolver(answers or {"example.com": [PUBLIC_IP]})
    monkeypatch.setattr(fetch, "_resolve", resolver)
    monkeypatch.setattr(fetch, "_transport", lambda: httpx.MockTransport(handler))
    return resolver


def ok(request: httpx.Request) -> httpx.Response:
    return httpx.Response(200, headers=HTML_HEADERS, content=b"<html><body>Hi</body></html>")


def code_of(url: str) -> str:
    with pytest.raises(fetch.FetchError) as info:
        fetch.fetch_html(url)
    return info.value.code


@pytest.mark.parametrize(
    "ip",
    [
        "127.0.0.1",
        "10.1.2.3",
        "172.16.0.5",
        "172.31.255.255",
        "192.168.1.1",
        "169.254.169.254",
        "0.0.0.0",
        "100.64.0.1",
        "224.0.0.1",
        "240.0.0.1",
        "::1",
        "::",
        "fe80::1",
        "fc00::1",
        "ff02::1",
        "::ffff:127.0.0.1",
        "::ffff:10.0.0.1",
        "::ffff:169.254.169.254",
        "64:ff9b::7f00:1",
    ],
)
def test_blocked_address_is_refused_without_connecting(monkeypatch, ip) -> None:
    def handler(request):
        raise AssertionError("must not connect")

    install(monkeypatch, handler, {"example.com": [ip]})
    assert code_of("http://example.com/") == "invalid_url"


def test_any_blocked_address_among_answers_refuses_the_host(monkeypatch) -> None:
    install(monkeypatch, ok, {"example.com": [PUBLIC_IP, "10.0.0.1"]})
    assert code_of("http://example.com/") == "invalid_url"


@pytest.mark.parametrize(
    "url",
    [
        "ftp://example.com/",
        "file:///etc/passwd",
        "javascript:alert(1)",
        "http://example.com:8080/",
        "https://example.com:22/",
        "http://user:pass@example.com/",
        "http:///nohost",
        "not a url",
    ],
)
def test_bad_scheme_port_or_shape_is_refused(monkeypatch, url) -> None:
    install(monkeypatch, ok)
    assert code_of(url) == "invalid_url"


def test_explicit_ports_80_and_443_are_allowed(monkeypatch) -> None:
    install(monkeypatch, ok)
    assert fetch.fetch_html("http://example.com:80/").body
    assert fetch.fetch_html("https://example.com:443/").body


def test_ip_literal_host_is_checked(monkeypatch) -> None:
    install(monkeypatch, ok, {"127.0.0.1": ["127.0.0.1"]})
    assert code_of("http://127.0.0.1/") == "invalid_url"


def test_connection_goes_to_verified_ip_with_original_host(monkeypatch, seen) -> None:
    def handler(request):
        seen.append(request)
        return ok(request)

    resolver = install(monkeypatch, handler)
    fetch.fetch_html("https://example.com/page?x=1")
    assert resolver.calls == ["example.com"]
    assert seen[0].url.host == PUBLIC_IP
    assert seen[0].headers["Host"] == "example.com"
    assert seen[0].extensions["sni_hostname"] == "example.com"
    assert seen[0].url.path == "/page"


def test_dns_rebinding_second_answer_is_never_used(monkeypatch, seen) -> None:
    answers = iter([[PUBLIC_IP], ["127.0.0.1"]])
    calls: list[str] = []

    def rebinding(host):
        calls.append(host)
        return next(answers)

    def handler(request):
        seen.append(request)
        return ok(request)

    monkeypatch.setattr(fetch, "_resolve", rebinding)
    monkeypatch.setattr(fetch, "_transport", lambda: httpx.MockTransport(handler))
    fetch.fetch_html("http://example.com/")
    assert calls == ["example.com"]
    assert [r.url.host for r in seen] == [PUBLIC_IP]


def test_redirect_to_private_address_is_refused(monkeypatch) -> None:
    def handler(request):
        if request.headers["Host"] == "example.com":
            return httpx.Response(302, headers={"Location": "http://internal.test/"})
        raise AssertionError("must not connect")

    install(monkeypatch, handler, {"example.com": [PUBLIC_IP], "internal.test": ["10.0.0.7"]})
    assert code_of("http://example.com/") == "invalid_url"


def test_redirect_to_other_port_is_refused(monkeypatch) -> None:
    def handler(request):
        return httpx.Response(302, headers={"Location": "http://example.com:6379/"})

    install(monkeypatch, handler)
    assert code_of("http://example.com/") == "invalid_url"


def test_relative_redirect_is_followed_and_rechecked(monkeypatch, seen) -> None:
    def handler(request):
        seen.append(request)
        if request.url.path == "/start":
            return httpx.Response(301, headers={"Location": "/final"})
        return ok(request)

    resolver = install(monkeypatch, handler)
    page = fetch.fetch_html("http://example.com/start")
    assert page.body
    assert resolver.calls == ["example.com", "example.com"]
    assert [r.url.path for r in seen] == ["/start", "/final"]


def redirecting(count: int):
    def handler(request):
        hop = int(request.url.path.strip("/") or 0)
        if hop < count:
            return httpx.Response(302, headers={"Location": f"/{hop + 1}"})
        return ok(request)

    return handler


def test_three_redirects_are_followed(monkeypatch) -> None:
    install(monkeypatch, redirecting(3))
    assert fetch.fetch_html("http://example.com/").body


def test_four_redirects_are_refused(monkeypatch) -> None:
    install(monkeypatch, redirecting(4))
    assert code_of("http://example.com/") == "too_many_redirects"


def test_body_over_two_megabytes_is_refused(monkeypatch) -> None:
    big = b"a" * (fetch.MAX_BODY_BYTES + 1)
    install(monkeypatch, lambda r: httpx.Response(200, headers=HTML_HEADERS, content=big))
    assert code_of("http://example.com/") == "too_large"


def test_body_of_exactly_two_megabytes_is_accepted(monkeypatch) -> None:
    exact = b"a" * fetch.MAX_BODY_BYTES
    install(monkeypatch, lambda r: httpx.Response(200, headers=HTML_HEADERS, content=exact))
    assert len(fetch.fetch_html("http://example.com/").body) == fetch.MAX_BODY_BYTES


def test_declared_content_length_over_limit_is_refused_early(monkeypatch) -> None:
    headers = {**HTML_HEADERS, "Content-Length": str(fetch.MAX_BODY_BYTES + 1)}

    def handler(request):
        return httpx.Response(200, headers=headers, content=b"x")

    install(monkeypatch, handler)
    assert code_of("http://example.com/") == "too_large"


@pytest.mark.parametrize("content_type", ["application/pdf", "image/png", "application/json", ""])
def test_non_html_content_type_is_refused(monkeypatch, content_type) -> None:
    headers = {"Content-Type": content_type} if content_type else {}
    install(monkeypatch, lambda r: httpx.Response(200, headers=headers, content=b"%PDF"))
    assert code_of("http://example.com/") == "not_html"


def test_request_timeout_is_reported(monkeypatch) -> None:
    def handler(request):
        raise httpx.ReadTimeout("slow", request=request)

    install(monkeypatch, handler)
    assert code_of("http://example.com/") == "fetch_timeout"


def test_total_deadline_stops_a_redirect_chain(monkeypatch) -> None:
    clock = iter(range(0, 1000, 6))
    monkeypatch.setattr(fetch, "_monotonic", lambda: float(next(clock)))
    install(monkeypatch, redirecting(3))
    assert code_of("http://example.com/") == "fetch_timeout"


def test_per_request_timeout_is_ten_seconds(monkeypatch, seen) -> None:
    def handler(request):
        seen.append(request)
        return ok(request)

    install(monkeypatch, handler)
    fetch.fetch_html("http://example.com/")
    assert seen[0].extensions["timeout"]["read"] == 10


def test_network_error_does_not_leak_details(monkeypatch) -> None:
    def handler(request):
        raise httpx.ConnectError(f"connect to {PUBLIC_IP} refused", request=request)

    install(monkeypatch, handler)
    with pytest.raises(fetch.FetchError) as info:
        fetch.fetch_html("http://example.com/")
    assert info.value.code == "fetch_failed"
    assert PUBLIC_IP not in info.value.message


def test_http_error_status_is_a_fetch_failure(monkeypatch) -> None:
    install(monkeypatch, lambda r: httpx.Response(404, headers=HTML_HEADERS, content=b"x"))
    assert code_of("http://example.com/") == "fetch_failed"


def test_unresolvable_host_is_a_fetch_failure(monkeypatch) -> None:
    def failing(host):
        raise OSError("nxdomain")

    monkeypatch.setattr(fetch, "_resolve", failing)
    assert code_of("http://example.com/") == "fetch_failed"


ARTICLE_HTML = (
    "<html><head><title>Deploy guide | Blog</title></head><body><nav>Home About</nav>"
    "<article><h1>Deploy guide</h1>"
    + "".join(
        f"<p>Paragraph {i}: we deploy the branch daily and check the logs after every release "
        "so that the team can fix problems quickly and keep users happy.</p>"
        for i in range(8)
    )
    + "</article><footer>Copyright</footer></body></html>"
).encode()


def test_extract_article_returns_title_and_paragraph_separated_text() -> None:
    title, text = fetch.extract_article(ARTICLE_HTML)
    assert "Deploy guide" in title
    assert "we deploy the branch daily" in text
    assert "\n\n" in text
    assert "Copyright" not in text


def test_extract_article_without_text_is_an_error() -> None:
    with pytest.raises(fetch.FetchError) as info:
        fetch.extract_article(b"<html><body></body></html>")
    assert info.value.code == "no_text"


def test_extract_article_resets_trafilatura_caches(monkeypatch) -> None:
    calls: list[int] = []
    monkeypatch.setattr(fetch, "reset_caches", lambda: calls.append(1))
    fetch.extract_article(ARTICLE_HTML)
    assert calls == [1]


def test_third_concurrent_import_is_busy() -> None:
    assert fetch._SLOTS.acquire(blocking=False)
    assert fetch._SLOTS.acquire(blocking=False)
    try:
        with pytest.raises(fetch.FetchError) as info:
            fetch.import_from_url("http://example.com/")
        assert info.value.code == "import_busy"
    finally:
        fetch._SLOTS.release()
        fetch._SLOTS.release()


def test_slot_is_released_after_failure(monkeypatch) -> None:
    install(monkeypatch, lambda r: httpx.Response(404, headers=HTML_HEADERS, content=b"x"))
    for _ in range(3):
        with pytest.raises(fetch.FetchError) as info:
            fetch.import_from_url("http://example.com/")
        assert info.value.code == "fetch_failed"


@pytest.mark.parametrize(
    "url",
    [
        "https://bücher.de/",
        "https://xn--bcher-kva.de/",
        "https://" + "a" * 64 + ".com/",
        "http://a..b/",
    ],
)
def test_odd_hostnames_never_crash(monkeypatch, url) -> None:
    def real_like(host):
        host.encode("ascii")
        return [PUBLIC_IP]

    monkeypatch.setattr(fetch, "_resolve", real_like)
    monkeypatch.setattr(fetch, "_transport", lambda: httpx.MockTransport(ok))
    try:
        fetch.fetch_html(url)
    except fetch.FetchError as exc:
        assert exc.code in {"invalid_url", "fetch_failed"}


@pytest.mark.parametrize("url", ["https://" + "a" * 64 + ".com/", "http://a..b/"])
def test_malformed_labels_are_invalid_url(monkeypatch, url) -> None:
    install(monkeypatch, ok)
    assert code_of(url) == "invalid_url"


def test_idn_host_is_resolved_and_sent_as_punycode(monkeypatch, seen) -> None:
    def handler(request):
        seen.append(request)
        return ok(request)

    resolver = install(monkeypatch, handler, {"xn--bcher-kva.de": [PUBLIC_IP]})
    fetch.fetch_html("https://bücher.de/")
    assert resolver.calls == ["xn--bcher-kva.de"]
    assert seen[0].headers["Host"] == "xn--bcher-kva.de"
    assert seen[0].extensions["sni_hostname"] == "xn--bcher-kva.de"


def test_compressed_response_is_refused(monkeypatch) -> None:
    headers = {**HTML_HEADERS, "Content-Encoding": "gzip"}
    install(monkeypatch, lambda r: httpx.Response(200, headers=headers, content=b"x"))
    assert code_of("http://example.com/") == "fetch_failed"


def test_request_asks_for_identity_encoding(monkeypatch, seen) -> None:
    def handler(request):
        seen.append(request)
        return ok(request)

    install(monkeypatch, handler)
    fetch.fetch_html("http://example.com/")
    assert seen[0].headers["Accept-Encoding"] == "identity"


def test_slow_dns_lookup_hits_the_deadline(monkeypatch) -> None:
    import threading

    release = threading.Event()
    monkeypatch.setattr(fetch, "TOTAL_DEADLINE", 0.2)
    monkeypatch.setattr(fetch, "_resolve", lambda host: release.wait(5) and [PUBLIC_IP])
    try:
        assert code_of("http://example.com/") == "fetch_timeout"
    finally:
        release.set()


def test_proxy_environment_is_ignored(monkeypatch, seen) -> None:
    for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy"):
        monkeypatch.setenv(name, "http://127.0.0.1:9")

    def handler(request):
        seen.append(request)
        return ok(request)

    install(monkeypatch, handler)
    fetch.fetch_html("https://example.com/")
    assert [r.url.host for r in seen] == [PUBLIC_IP]


def test_ipv6_literal_host_header_is_bracketed(monkeypatch, seen) -> None:
    def handler(request):
        seen.append(request)
        return ok(request)

    install(monkeypatch, handler, {"2606:4700::1111": ["2606:4700::1111"]})
    fetch.fetch_html("http://[2606:4700::1111]/")
    assert seen[0].headers["Host"] == "[2606:4700::1111]"


@pytest.mark.parametrize("ip", ["::7f00:1", "::ffff:0:7f00:1", "fec0::1"])
def test_legacy_ipv6_ranges_are_blocked(monkeypatch, ip) -> None:
    install(monkeypatch, ok, {"example.com": [ip]})
    assert code_of("http://example.com/") == "invalid_url"
