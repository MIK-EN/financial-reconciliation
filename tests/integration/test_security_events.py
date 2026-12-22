"""Every flow leaves an event, and no event or log line names a person."""

import logging

import pytest
from sqlalchemy import Engine

from tests.integration import email_auth as auth
from tests.integration import test_add_email as add_email
from tests.integration import test_password_reset as reset

accounts = add_email.accounts
EMAIL, NEW = "fresh@example.test", "a brand new synthetic password"


def test_sign_up_sign_in_and_reset_are_recorded_without_personal_data(
    test_engine: Engine, caplog: pytest.LogCaptureFixture
) -> None:
    client, headers = auth.browser()
    with caplog.at_level(logging.INFO):
        auth.start(client, headers, EMAIL)
        code = auth.code_for(test_engine, EMAIL)
        auth.confirm(client, headers, auth.wrong(code))
        auth.confirm(client, headers, code)
        other, other_headers = auth.browser()
        body = {"identifier": EMAIL, "password": "wrong synthetic password"}
        for _ in range(6):
            other.post("/api/v1/auth/login", headers=other_headers, json=body)
        clean = reset.clean_browser()
        reset.forgot(clean, "nobody@example.test")
        reset.forgot(clean, EMAIL)
        token = auth.code_for(test_engine, EMAIL)
        assert reset.reset(clean, token, NEW).status_code == 204

    recorded = add_email.events(test_engine)
    kinds = [kind for kind, _ in recorded]
    assert set(kinds) == {
        "auth.register.started",
        "auth.register.failed",
        "auth.register.confirmed",
        "auth.login.failed",
        "auth.login.delayed",
        "auth.reset.requested",
        "auth.reset.completed",
    }
    assert kinds.count("auth.login.failed") == 5 and kinds.count("auth.login.delayed") == 1
    assert kinds.count("auth.reset.requested") == 2
    seen = str(recorded) + caplog.text
    for secret in (EMAIL, "nobody@", auth.PASSWORD, NEW, token, code, "testclient"):
        assert secret not in seen
    assert all(code != value for _, meta in recorded for value in meta.values())
    assert "auth.login.delayed" in caplog.text
