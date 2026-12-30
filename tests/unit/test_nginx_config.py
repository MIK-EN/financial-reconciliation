import re
from pathlib import Path

import pytest

from english_for_developers.app import create_app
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


@pytest.mark.parametrize(
    ("path", "zone"),
    [
        ("/api/v1/auth/register/start", "email_zone"),
        ("/api/v1/auth/register/resend", "email_zone"),
        ("/api/v1/auth/password/forgot", "email_zone"),
        ("/api/v1/account/email/start", "email_zone"),
        ("/api/v1/account/email/confirm", "email_zone"),
        ("/api/v1/auth/register/confirm", "auth_zone"),
        ("/api/v1/auth/password/reset", "auth_zone"),
        ("/api/v1/auth/login", "auth_zone"),
    ],
)
def test_every_email_route_is_limited_before_the_app(path: str, zone: str) -> None:
    assert f"limit_req zone={zone} burst=5 nodelay;" in _location(path)
    assert "zone=email_zone:10m rate=5r/m" in CONFIG


def test_the_app_serves_every_limited_email_route() -> None:
    served = set(create_app().openapi()["paths"])
    limited = re.findall(r"location = (/api/v1/(?:auth|account/email)\S*) ", CONFIG)
    assert set(limited) <= served
    posts = {path for path in served if "/password/" in path or "/register/" in path}
    assert posts <= set(limited)


def test_an_import_is_limited_and_its_status_has_a_wider_zone() -> None:
    assert "limit_req zone=reader_zone" in _location("/api/v1/reader/imports")
    status = re.search(r"location /api/v1/reader/imports/ \{(.*?)\n    \}", CONFIG, re.DOTALL)
    assert status is not None
    assert "limit_req zone=import_status_zone" in status.group(1)
    assert "$binary_remote_addr zone=import_status_zone:10m rate=120r/m;" in CONFIG


def test_adding_a_student_by_code_is_limited_but_the_list_is_not() -> None:
    path = "/api/v1/account/teacher/students"
    block = _location(path)
    assert "limit_req zone=code_zone burst=5 nodelay;" in block
    # The same exact location serves the list: the zone key is empty for GET.
    assert "limit_req_zone $post_limit_key zone=code_zone:10m rate=10r/m;" in CONFIG
    assert re.search(r'map \$request_method \$post_limit_key \{\s*default "";\s*POST ', CONFIG)
    assert path in create_app().openapi()["paths"]
    api = re.search(r"location /api/ \{(.*?)\n    \}", CONFIG, re.DOTALL)
    assert api is not None
    directives = [line.strip() for line in api.group(1).splitlines() if line.strip()]
    for directive in directives:
        assert directive.startswith("#") or directive in block
