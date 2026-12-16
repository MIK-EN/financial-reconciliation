import hashlib
import time

import pytest

from english_for_developers.reader.text import (
    MAX_TEXT_BYTES,
    Token,
    normalize_text,
    split_paragraphs,
    tokenize,
    truncate_text,
)


def _words(paragraph: list[Token]) -> list[tuple[str, str]]:
    return [(token.t, token.lemma) for token in paragraph if token.lemma is not None]


@pytest.mark.parametrize(
    "text",
    [
        "Python 3.13 is released. Visit docs.python.org or https://example.com/a?b=1.",
        "Call `connect()` before retrying, then use snake_case and camelCase.",
        "word ( with a lonely paren, and don't, server's, café, привет.",
        "Tabs\tand  double  spaces — dashes… “quotes”!",
        "Email me: dev+test@example.com.",
    ],
)
def test_round_trip_is_lossless(text: str) -> None:
    result = tokenize(text)
    assert len(result.paragraphs) == 1
    assert "".join(token.t for token in result.paragraphs[0]) == text


def test_inflected_words_get_lemmas() -> None:
    (paragraph,) = tokenize("The branches were deployed.").paragraphs
    assert _words(paragraph) == [
        ("The", "the"),
        ("branches", "branch"),
        ("were", "be"),
        ("deployed", "deploy"),
    ]


def test_possessive_uses_base_lemma() -> None:
    (paragraph,) = tokenize("the server's logs").paragraphs
    assert ("server's", "server") in _words(paragraph)


def test_inline_code_and_identifiers_stay_unclickable() -> None:
    (paragraph,) = tokenize("Call `connect()` before retry_count and maxRetries.").paragraphs
    code = [token.t for token in paragraph if token.kind == "code"]
    assert code == ["`connect()`", "retry_count", "maxRetries"]
    assert all(token.lemma is None for token in paragraph if token.kind == "code")
    assert ("before", "before") in _words(paragraph)


def test_unsupported_constructs_are_plain_text() -> None:
    (paragraph,) = tokenize("Python 3.13 on docs.python.org (see word (").paragraphs
    assert _words(paragraph) == [
        ("Python", "python"),
        ("on", "on"),
        ("see", "see"),
        ("word", "word"),
    ]
    assert all(token.kind is None for token in paragraph)


def test_non_english_words_are_not_clickable() -> None:
    (paragraph,) = tokenize("привет world").paragraphs
    assert _words(paragraph) == [("world", "world")]


def test_paragraphs_split_on_blank_lines() -> None:
    result = tokenize("First one.\n\n\nSecond\nline.\r\n\r\nThird.")
    assert ["".join(t.t for t in p) for p in result.paragraphs] == [
        "First one.",
        "Second\nline.",
        "Third.",
    ]


def test_fenced_code_block_is_one_code_paragraph() -> None:
    text = "Intro.\n\n```python\nx = 1\n\nprint(x)\n```\nOutro text."
    assert split_paragraphs(text) == [
        ("Intro.", False),
        ("```python\nx = 1\n\nprint(x)\n```", True),
        ("Outro text.", False),
    ]
    code = tokenize(text).paragraphs[1]
    assert len(code) == 1 and code[0].kind == "code" and code[0].lemma is None


def test_unclosed_fence_runs_to_end() -> None:
    assert split_paragraphs("```\nopen\n\nstill code") == [("```\nopen\n\nstill code", True)]


def test_hash_is_of_normalized_text() -> None:
    result = tokenize("a\r\nb")
    assert result.text == "a\nb"
    assert result.text_sha256 == hashlib.sha256(b"a\nb").hexdigest()


def test_small_text_is_not_truncated() -> None:
    assert truncate_text("hello") == ("hello", False)


def test_truncates_at_paragraph_boundary_within_limit() -> None:
    cut, truncated = truncate_text("aaaaaaaaaa\n\nbbbbbbbbbb", max_bytes=15)
    assert truncated and cut == "aaaaaaaaaa"


def test_truncates_by_characters_when_boundary_is_in_first_half() -> None:
    cut, truncated = truncate_text("aa\n\nbbbbbbbbbbbbbbbb", max_bytes=12)
    assert truncated and cut == "aa\n\nbbbbbbbb"


def test_truncates_multibyte_without_breaking_characters() -> None:
    cut, truncated = truncate_text("я" * 10, max_bytes=7)
    assert truncated and cut == "я" * 3
    assert len(cut.encode()) <= 7


def test_limit_boundary_exact_bytes() -> None:
    at_limit = "a" * MAX_TEXT_BYTES
    assert truncate_text(at_limit) == (at_limit, False)
    cut, truncated = truncate_text(at_limit + "a")
    assert truncated and len(cut.encode()) == MAX_TEXT_BYTES


def test_empty_and_blank_text_have_no_paragraphs() -> None:
    assert tokenize("").paragraphs == []
    assert tokenize(" \n\n \t ").paragraphs == []


def test_triple_backticks_with_backtick_in_info_string_do_not_open_a_fence() -> None:
    assert split_paragraphs("```npm install``` first.\n\nNext para.") == [
        ("```npm install``` first.", False),
        ("Next para.", False),
    ]


def test_closing_fence_cannot_have_info_string() -> None:
    assert split_paragraphs("```\ncode\n```python\nmore\n```") == [
        ("```\ncode\n```python\nmore\n```", True)
    ]


def test_tilde_fence_needs_matching_closer() -> None:
    assert split_paragraphs("~~~\na\n```\nb\n~~~\nafter") == [
        ("~~~\na\n```\nb\n~~~", True),
        ("after", False),
    ]


def test_lemmas_are_always_lowercase() -> None:
    (paragraph,) = tokenize("I read about Christmas").paragraphs
    assert all(lemma == lemma.lower() for _, lemma in _words(paragraph))


def test_domains_with_capitals_are_plain_text() -> None:
    (paragraph,) = tokenize("Push to GitHub.com and read README.md at www.Example.org").paragraphs
    assert _words(paragraph) == [
        ("Push", "push"),
        ("to", "to"),
        ("and", "and"),
        ("read", "read"),
        ("at", "at"),
    ]


@pytest.mark.parametrize(
    "text",
    [
        "-a" * 131_000,
        "-" * 262_000,
        "a." * 131_000,
        "a@" * 131_000,
        "`" * 262_000,
        "`a " * 87_000,
        "http://" * 37_000,
        "a_" * 131_000,
        "\n \n" * 87_000,
        "1." * 131_000,
        "```\n" * 65_000,
        "'a" * 131_000,
    ],
    ids=[
        "dash-a",
        "dashes",
        "dots",
        "ats",
        "backticks",
        "open-backticks",
        "urls",
        "underscores",
        "blank-lines",
        "numbers",
        "fences",
        "apostrophes",
    ],
)
def test_hostile_input_of_max_size_is_tokenized_in_linear_time(text: str) -> None:
    started = time.perf_counter()
    result = tokenize(text)
    elapsed = time.perf_counter() - started
    assert elapsed < 3.0, f"{elapsed:.1f}s"
    assert len(result.text.encode()) <= MAX_TEXT_BYTES


def test_control_characters_are_dropped_but_tabs_and_breaks_stay() -> None:
    assert normalize_text("a\x00b\x0bc\x1fd\x7fe\tf\r\ng") == "abcde\tf\ng"
