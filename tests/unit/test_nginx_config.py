import re
from pathlib import Path

from english_for_developers.reader.text import MAX_TEXT_BYTES

CONFIG = (Path(__file__).parents[2] / "deploy" / "nginx.conf").read_text()


def _location(path: str) -> str:
    match = re.search(rf"location = {re.escape(path)} \{{(.*?)\n    \}}", CONFIG, re.DOTALL)
    assert match is not None, path
    return match.group(1)


def test_article_routes_allow_exactly_the_text_limit() -> None:
    assert MAX_TEXT_BYTES == 256 * 1024
    for path in ("/api/v1/reader/extract", "/api/v1/reader/documents"):
        assert "client_max_body_size 256k;" in _location(path)


def test_server_default_stays_16k_and_extract_is_rate_limited() -> None:
    assert re.findall(r"client_max_body_size (\S+);", CONFIG).count("16k") == 1
    assert "limit_req zone=reader_zone" in _location("/api/v1/reader/extract")
    assert "zone=reader_zone:10m rate=30r/m" in CONFIG
