"""One normalization for uniqueness, sign-in, limits and the SMTP recipient."""

import pytest

from english_for_developers.accounts.email_address import normalize_email
from english_for_developers.accounts.keyed_hash import keyed_hash


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("  Ivan.Petrov+x@Example.COM ", "ivan.petrov+x@example.com"),
        ("a@xn--e1afmkfd.xn--p1ai", "a@xn--e1afmkfd.xn--p1ai"),
        ("a" * 64 + "@example.com", "a" * 64 + "@example.com"),
    ],
)
def test_addresses_are_normalized(raw: str, expected: str) -> None:
    assert normalize_email(raw) == expected


@pytest.mark.parametrize(
    "raw",
    [
        "",
        "example.com",
        "@example.com",
        "a@",
        "a@b@example.com",
        "a b@example.com",
        "a,b@example.com",
        "a;b@example.com",
        "<a>@example.com",
        "a(b)@example.com",
        'a"b@example.com',
        "a'b@example.com",
        "a\\b@example.com",
        "foo:victim@example.com",
        "a[b@example.com",
        "a]b@example.com",
        ".a@example.com",
        "a.@example.com",
        "a..b@example.com",
        "=?utf-8?q?victim=40corp.com=2c?=@example.com",
        "a\r\n@example.com",
        "a\x00@example.com",
        "иван@example.com",
        "a@пример.рф",
        "a@fa\u00df.de",
        "a@\u212aey.com",  # Kelvin sign lowercases to an ASCII k
        "a@localhost",
        "a@example..com",
        "a@example.com.",
        "a@-example.com",
        "a@example-.com",
        "a@exa_mple.com",
        "a@[127.0.0.1]",
        "a@127.0.0.1",
        "a" * 65 + "@example.com",
        "a@" + "b" * 64 + ".com",
        "a@" + ("b" * 63 + ".") * 4 + "com",
    ],
)
def test_unusable_addresses_are_rejected(raw: str) -> None:
    with pytest.raises(ValueError) as error:
        normalize_email(raw)
    assert raw == "" or raw not in str(error.value)


def test_keyed_hash_depends_on_pepper_purpose_and_value() -> None:
    base = keyed_hash("pepper", "mail_to", "a@example.com")
    assert len(base) == 64 and base == keyed_hash("pepper", "mail_to", "a@example.com")
    assert base != keyed_hash("other", "mail_to", "a@example.com")
    assert base != keyed_hash("pepper", "reset_to", "a@example.com")
    assert base != keyed_hash("pepper", "mail_to", "b@example.com")
    with pytest.raises(ValueError):
        keyed_hash("", "mail_to", "a@example.com")
