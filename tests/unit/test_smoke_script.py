import os
import subprocess
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "smoke.sh"
INDEX_OK = b'<html><body><div id="root"></div></body></html>'
HEALTH_OK = b'{"status":"ok"}'


class Site:
    """Local site with a configurable response per path."""

    def __init__(self) -> None:
        self.routes: dict[str, tuple[int, bytes]] = {}
        self.hits: list[str] = []
        site = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                site.hits.append(self.path)
                status, body = site.routes.get(self.path, (404, b"not found"))
                self.send_response(status)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format: str, *args: object) -> None:
                pass

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def set(self, index: tuple[int, bytes], health: tuple[int, bytes]) -> None:
        self.routes = {"/": index, "/api/v1/health": health}


@pytest.fixture
def site() -> Iterator[Site]:
    s = Site()
    thread = threading.Thread(target=s.server.serve_forever, daemon=True)
    thread.start()
    yield s
    s.server.shutdown()
    s.server.server_close()


def smoke(url: str, attempts: str = "2") -> subprocess.CompletedProcess[str]:
    assert SCRIPT.is_file(), f"Script does not exist: {SCRIPT}"
    env = {**os.environ, "SMOKE_SLEEP": "0", "SMOKE_ATTEMPTS": attempts}
    return subprocess.run(
        ["bash", str(SCRIPT), url], env=env, capture_output=True, text=True, check=False
    )


def test_ok_site_passes(site: Site) -> None:
    site.set((200, INDEX_OK), (200, HEALTH_OK))
    result = smoke(site.url)
    assert result.returncode == 0, result.stderr


def test_api_error_fails_after_retries(site: Site) -> None:
    site.set((200, INDEX_OK), (500, b"boom"))
    result = smoke(site.url, attempts="3")
    assert result.returncode != 0
    assert site.hits.count("/api/v1/health") == 3


def test_index_without_root_fails(site: Site) -> None:
    site.set((200, b"<html>maintenance</html>"), (200, HEALTH_OK))
    assert smoke(site.url).returncode != 0


def test_index_error_status_fails_despite_good_body(site: Site) -> None:
    site.set((500, INDEX_OK), (200, HEALTH_OK))
    assert smoke(site.url).returncode != 0


def test_health_error_status_fails_despite_good_body(site: Site) -> None:
    site.set((200, INDEX_OK), (503, HEALTH_OK))
    assert smoke(site.url).returncode != 0


def test_health_body_must_say_ok(site: Site) -> None:
    site.set((200, INDEX_OK), (200, b'{"status":"degraded"}'))
    assert smoke(site.url).returncode != 0


def test_unreachable_site_fails() -> None:
    assert smoke("http://127.0.0.1:1", attempts="1").returncode != 0


def test_missing_argument_fails() -> None:
    result = subprocess.run(["bash", str(SCRIPT)], capture_output=True, text=True, check=False)
    assert result.returncode != 0


def test_failure_output_has_no_response_body(site: Site) -> None:
    site.set((200, INDEX_OK), (500, b"SECRET-BODY-TEXT"))
    result = smoke(site.url)
    assert "SECRET-BODY-TEXT" not in result.stdout + result.stderr
