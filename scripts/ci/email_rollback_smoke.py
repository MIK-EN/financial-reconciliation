"""Against the smoke stack with EMAIL_AUTH_ENABLED off (values are synthetic)."""

import json
import sys
from http.client import HTTPMessage
from urllib.error import HTTPError
from urllib.request import Request, urlopen

BASE = sys.argv[1]
OLD = "synthetic smoke password 1"
NEW = "synthetic smoke password 2"


def post(path: str, body: dict[str, str], headers: dict[str, str]) -> tuple[int, HTTPMessage, str]:
    request = Request(
        BASE + path,
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "Origin": BASE, **headers},
    )
    try:
        with urlopen(request, timeout=20) as response:
            return response.status, response.headers, response.read().decode()
    except HTTPError as error:
        return error.code, error.headers, error.read().decode()


def guest() -> dict[str, str]:
    status, headers, body = post("/api/v1/browser-session", {}, {})
    assert status == 201, f"browser-session: {status}"
    # The production cookie is Secure; over loopback HTTP it is passed by hand.
    cookie = headers["Set-Cookie"].split(";")[0]
    return {"Cookie": cookie, "X-CSRF-Token": json.loads(body)["csrf_token"]}


def sign_in(password: str) -> int:
    body = {"identifier": "smoke@example.test", "password": password}
    return post("/api/v1/auth/login", body, guest())[0]


assert sign_in(OLD) == 200, "sign-in by email with the flag off"
reset = {"token": "smoke-reset-token", "password": NEW}
assert post("/api/v1/auth/password/reset", reset, {})[0] == 204, "an issued link"
assert sign_in(NEW) == 200, "sign-in with the new password"

seen = [post("/api/v1/auth/password/forgot", {"email": "a@example.test"}, {}) for _ in range(8)]
assert seen[0][0] == 404, "new links are off"
assert seen[-1][0] == 429 and seen[-1][1]["Retry-After"] == "60", "the email zone limits"
print("email rollback checks: OK")
