"""A page of countless tags or attributes would need more memory than the server has."""

import gzip
import zlib

import gzip
import zlib

import pytest

from english_for_developers.reader import fetch

TEXT = b"<p>The quick brown fox jumps over the lazy dog and keeps running far away.</p>"


def _page(extra: bytes) -> bytes:
    return b"<html><body><article>" + TEXT * 3 + extra + b"</article></body></html>"


@pytest.mark.parametrize("extra", [b"<br>" * fetch.MAX_MARKUP, b" =" * (fetch.MAX_MARKUP + 1)])
def test_too_much_markup_is_refused_before_parsing(
    monkeypatch: pytest.MonkeyPatch, extra: bytes
) -> None:
    monkeypatch.setattr(fetch.trafilatura, "extract", lambda *_, **__: pytest.fail("parsed"))

    with pytest.raises(fetch.FetchError) as caught:
        fetch.extract_article(_page(extra))

    assert caught.value.code == "too_large"


@pytest.mark.parametrize("pack", [gzip.compress, zlib.compress])
def test_a_compressed_body_is_refused_before_parsing(monkeypatch: pytest.MonkeyPatch, pack) -> None:
    monkeypatch.setattr(fetch.trafilatura, "extract", lambda *_, **__: pytest.fail("parsed"))
    bomb = pack(_page(b"<br>" * 500_000))

    with pytest.raises(fetch.FetchError) as caught:
        fetch.extract_article(bomb)

    assert caught.value.code == "not_html"


def test_the_limit_counts_decoded_characters(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(fetch.trafilatura, "extract", lambda *_, **__: pytest.fail("parsed"))
    body = _page(b"<br>" * fetch.MAX_MARKUP).decode().encode("cp037")
    assert b"<" not in body

    with pytest.raises(fetch.FetchError) as caught:
        fetch.extract_article(body)

    assert caught.value.code == "too_large"


def test_a_page_at_the_limit_is_read() -> None:
    body = _page(b"")
    body = _page(b" =" * (fetch.MAX_MARKUP - body.count(b"=")))

    assert "quick brown fox" in fetch.extract_article(body)[1]
