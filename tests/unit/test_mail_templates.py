"""Letter texts."""

import pytest

from english_for_developers.mail.templates import render

BASE = "https://example.test"


@pytest.mark.parametrize("kind", ["register_code", "add_email_code"])
def test_code_letters_carry_the_code_and_no_link(kind: str) -> None:
    subject, body = render(kind, "042137", public_base_url=BASE)
    assert "042137" in body and "042137" not in subject
    assert "http" not in body


def test_reset_link_keeps_the_token_in_the_fragment() -> None:
    _, body = render("reset_link", "tok-en_1", public_base_url=BASE)
    assert f"{BASE}/reset-password#tok-en_1" in body


def test_password_changed_needs_no_secret() -> None:
    _, body = render("password_changed", None, public_base_url=BASE)
    assert "изменён" in body and f"{BASE}/account" in body


@pytest.mark.parametrize(("kind", "secret"), [("register_code", None), ("newsletter", "x")])
def test_unusable_letters_are_refused(kind: str, secret: str | None) -> None:
    with pytest.raises(ValueError):
        render(kind, secret, public_base_url=BASE)
