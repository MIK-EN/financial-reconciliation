"""Email auth settings: required only when the flag is on, loopback-only plaintext SMTP."""

import logging

import pytest
from cryptography.fernet import Fernet

from english_for_developers.app import create_app
from english_for_developers.email_settings import EmailSettings

VALID = {
    "EMAIL_AUTH_ENABLED": "true",
    "SMTP_HOST": "127.0.0.1",
    "SMTP_PORT": "1025",
    "SMTP_TLS": "none",
    "MAIL_FROM": "no-reply@localhost.test",
    "MAIL_DAILY_CAP": "200",
    "PUBLIC_BASE_URL": "http://127.0.0.1:5173/",
    "AUTH_PEPPER": "p" * 32,
    "OUTBOX_KEY": Fernet.generate_key().decode(),
}
REMOTE = VALID | {
    "SMTP_HOST": "smtp.example.test",
    "SMTP_PORT": "465",
    "SMTP_TLS": "ssl",
    "SMTP_USER": "mailer",
    "SMTP_PASSWORD": "smtp-secret",
    "PUBLIC_BASE_URL": "https://example.test",
}


def test_valid_local_and_remote_settings() -> None:
    local = EmailSettings.from_env(VALID)
    assert (local.enabled, local.smtp_port, local.daily_cap) == (True, 1025, 200)
    assert local.public_base_url == "http://127.0.0.1:5173"
    assert EmailSettings.from_env(REMOTE).smtp_tls == "ssl"
    assert EmailSettings.from_env(VALID | {"SMTP_HOST": "::1"}).smtp_host == "::1"


@pytest.mark.parametrize("flag", [None, "", "false"])
def test_disabled_flag_needs_nothing_and_ignores_empty_values(flag: str | None) -> None:
    environ = {"SMTP_PORT": "", "MAIL_DAILY_CAP": "", "PUBLIC_BASE_URL": ""}
    if flag is not None:
        environ["EMAIL_AUTH_ENABLED"] = flag
    assert EmailSettings.from_env(environ).enabled is False


@pytest.mark.parametrize(
    "name",
    [
        "SMTP_HOST",
        "SMTP_PORT",
        "SMTP_TLS",
        "MAIL_FROM",
        "MAIL_DAILY_CAP",
        "PUBLIC_BASE_URL",
        "AUTH_PEPPER",
        "OUTBOX_KEY",
    ],
)
def test_enabled_flag_requires_every_setting(name: str) -> None:
    with pytest.raises(ValueError, match=name):
        EmailSettings.from_env(VALID | {name: ""})


@pytest.mark.parametrize(
    ("base", "name", "value"),
    [
        (VALID, "EMAIL_AUTH_ENABLED", "yes"),
        (REMOTE, "SMTP_TLS", "none"),
        (VALID, "SMTP_HOST", "127.0.0.1.example.test"),
        (VALID, "SMTP_HOST", "localhost.example.test"),
        (VALID, "SMTP_HOST", "evil-localhost"),
        (VALID, "SMTP_HOST", "mailpit"),
        (VALID, "MAIL_FROM", "a@example.test junk"),
        (VALID, "MAIL_FROM", "a@example. test"),
        (VALID, "MAIL_FROM", "Name <a@example.test"),
        (VALID, "MAIL_FROM", "Name\r\n X <a@example.test>"),
        (REMOTE, "PUBLIC_BASE_URL", "https://:443"),
        (VALID, "MAIL_FROM", "garbage"),
        (VALID, "MAIL_FROM", "no-reply@"),
        (VALID, "MAIL_FROM", "a@example.test\r\nBcc: b@example.test"),
        (REMOTE, "PUBLIC_BASE_URL", "https://example.test#"),
        (REMOTE, "PUBLIC_BASE_URL", "https://example.test?"),
        (REMOTE, "PUBLIC_BASE_URL", "https://example.test:abc"),
        (REMOTE, "PUBLIC_BASE_URL", "https://example.test:99999"),
        (REMOTE, "PUBLIC_BASE_URL", "https://exa mple.test"),
        (REMOTE, "PUBLIC_BASE_URL", "https://example.test/\nx"),
        (REMOTE, "PUBLIC_BASE_URL", "https://[secretvalue]"),
        (REMOTE, "SMTP_TLS", "plain"),
        (REMOTE, "PUBLIC_BASE_URL", "http://example.test"),
        (REMOTE, "PUBLIC_BASE_URL", "http://127.0.0.1.example.test"),
        (REMOTE, "PUBLIC_BASE_URL", "https://example.test/?next=1"),
        (REMOTE, "PUBLIC_BASE_URL", "https://example.test/#x"),
        (REMOTE, "PUBLIC_BASE_URL", "https://user@example.test"),
        (REMOTE, "PUBLIC_BASE_URL", "ftp://example.test"),
        (REMOTE, "SMTP_PASSWORD", ""),
        (VALID, "SMTP_PORT", "70000"),
        (VALID, "SMTP_PORT", "smtp"),
        (VALID, "MAIL_DAILY_CAP", "0"),
        (VALID, "AUTH_PEPPER", "short"),
        (VALID, "OUTBOX_KEY", "not-a-fernet-key"),
    ],
)
def test_enabled_flag_rejects_unsafe_values(base: dict[str, str], name: str, value: str) -> None:
    with pytest.raises(ValueError) as error:
        EmailSettings.from_env(base | {name: value})
    # The loopback rule is reported under SMTP_TLS whichever half is wrong.
    expected = "SMTP_TLS" if name == "SMTP_HOST" else name.removesuffix("_PASSWORD")
    assert expected in str(error.value)
    assert "secretvalue" not in str(error.value)


def test_disabled_flag_keeps_configured_mail_for_the_queue_and_issued_links() -> None:
    settings = EmailSettings.from_env(VALID | {"EMAIL_AUTH_ENABLED": "false"})
    assert (settings.enabled, settings.smtp_host, settings.daily_cap) == (False, "127.0.0.1", 200)
    assert settings.outbox_key == VALID["OUTBOX_KEY"]
    without_pepper = VALID | {"EMAIL_AUTH_ENABLED": "false", "AUTH_PEPPER": ""}
    assert EmailSettings.from_env(without_pepper).smtp_host == "127.0.0.1"


@pytest.mark.parametrize(("name", "value"), [("OUTBOX_KEY", ""), ("SMTP_TLS", "none")])
def test_disabled_flag_ignores_unusable_mail_settings(
    name: str, value: str, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.WARNING):
        settings = EmailSettings.from_env(REMOTE | {"EMAIL_AUTH_ENABLED": "false", name: value})
    assert (settings.smtp_host, settings.auth_pepper) == ("", REMOTE["AUTH_PEPPER"])
    assert "mail settings are ignored" in caplog.text
    assert REMOTE["SMTP_PASSWORD"] not in caplog.text


def test_sender_may_carry_a_display_name() -> None:
    sender = "Уроки <no-reply@example.test>"
    assert EmailSettings.from_env(VALID | {"MAIL_FROM": sender}).mail_from == sender


def test_secrets_stay_out_of_repr_and_errors() -> None:
    text = repr(EmailSettings.from_env(REMOTE))
    for name in ("SMTP_PASSWORD", "AUTH_PEPPER", "OUTBOX_KEY"):
        assert REMOTE[name] not in text
    with pytest.raises(ValueError) as error:
        EmailSettings.from_env(VALID | {"OUTBOX_KEY": "leaky-value"})
    assert "leaky-value" not in str(error.value)


def test_app_refuses_to_start_with_incomplete_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    for name, value in (VALID | {"OUTBOX_KEY": ""}).items():
        monkeypatch.setenv(name, value)
    with pytest.raises(ValueError, match="OUTBOX_KEY"):
        create_app()


def test_app_warns_when_the_pepper_is_missing(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.delenv("EMAIL_AUTH_ENABLED", raising=False)
    monkeypatch.delenv("AUTH_PEPPER", raising=False)
    with caplog.at_level(logging.WARNING):
        create_app()
    assert "AUTH_PEPPER" in caplog.text
