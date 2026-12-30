import pytest

from english_for_developers.mentor.urls import URL_MAX, check_url


@pytest.mark.parametrize(
    "url",
    [
        "https://zoom.us/j/123?pwd=a%20b#x",
        "HTTPS://Example.test:8443/board",
        "https://доска.рф/урок",
        "https://[2001:db8::1]/",
        "https://e.test/" + "a" * (URL_MAX - 15),
    ],
)
def test_https_links_are_kept_as_typed(url: str) -> None:
    assert check_url(url) == url


@pytest.mark.parametrize(
    "url",
    [
        "",
        "http://e.test/",
        "javascript:alert(1)",
        "//e.test/",
        "e.test",
        "https:e.test",
        "https://",
        "https:///path",
        "https://:443/",
        "https://user@e.test/",
        "https://user:secret@e.test/",
        "https://@e.test/",
        "https://e.test\\@evil.test/",
        " https://e.test/",
        "https://e.test/a b",
        "https://e.test/\u00a0",
        "https://e.test/\n",
        "https://e.test/\x00",
        "https://e.test/\u202e",
        "https://e.test/\ud800",
        "https://[e.test/",
        "https://e.test:port/",
        "https://e.test/" + "a" * (URL_MAX - 14),
    ],
)
def test_other_links_are_refused_without_echoing_them(url: str) -> None:
    with pytest.raises(ValueError, match="^link must be a plain https address$"):
        check_url(url)
