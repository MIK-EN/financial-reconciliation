"""Мягкий токенизатор читалки.

В отличие от строгого разбора surface-v1, ничего не отвергает: всё, что не
распознано как английское слово, остаётся обычным текстом. Склейка `t` всех
токенов абзаца всегда равна исходному абзацу (round-trip).
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from typing import Literal

import simplemma

MAX_TEXT_BYTES = 256 * 1024
# `extract` cuts the article here, below the 256 KB body limit of `POST /documents`: the client
# sends the text back as JSON, where `\n` and `"` take two bytes (control characters are
# stripped in `normalize_text`), and the title and URL need room as well.
TRUNCATE_BYTES = 120 * 1024

TokenKind = Literal["code"]


@dataclass(frozen=True, slots=True)
class Token:
    """`lemma` задан только у кликабельных слов; `kind="code"` — код, не кликается."""

    t: str
    lemma: str | None = None
    kind: TokenKind | None = None


@dataclass(frozen=True, slots=True)
class TokenizedText:
    text: str
    text_sha256: str
    truncated: bool
    paragraphs: list[list[Token]]


_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")
_BLANK_LINE = re.compile(r"\n[ \t]*\n(?:[ \t]*\n)*")

_INLINE_CODE = r"`[^`\n]+`"
_URL = r"https?://[^\s<>\"']*[^\s<>\"'.,;:!?)\]]"
# Lookbehind: матч начинается только в начале серии символов, иначе ReDoS (квадратичное время).
_EMAIL = r"(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+"
_DOMAIN = r"(?<![\w.-])[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[a-z]{2,}(?![\w-])"
_IDENTIFIER = r"[A-Za-z]+(?:_[A-Za-z0-9]+)+|[a-z]+[A-Z][A-Za-z0-9]*"
_NUMBERISH = r"[A-Za-z]*\d+(?:[.,]\d+)*[A-Za-z0-9]*"
_WORD = r"[^\W\d_]+(?:['’][^\W\d_]+)*"

_TOKEN = re.compile(
    rf"(?P<inline>{_INLINE_CODE})"
    rf"|(?P<plain_url>{_URL}|{_EMAIL}|{_DOMAIN})"
    rf"|(?P<ident>{_IDENTIFIER})"
    rf"|(?P<number>{_NUMBERISH})"
    rf"|(?P<word>{_WORD})"
    r"|(?P<other>.)",
    re.DOTALL,
)


_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def normalize_text(text: str) -> str:
    """Line breaks to `\\n`; control characters (6 bytes each in JSON) are dropped."""
    return _CONTROL.sub("", text.replace("\r\n", "\n").replace("\r", "\n"))


def truncate_text(text: str, max_bytes: int = MAX_TEXT_BYTES) -> tuple[str, bool]:
    """Режет по границе абзаца, если она есть во второй половине лимита, иначе по символу."""
    data = text.encode("utf-8")
    if len(data) <= max_bytes:
        return text, False
    head = data[:max_bytes].decode("utf-8", errors="ignore")
    boundary = head.rfind("\n\n")
    if boundary > len(head) // 2:
        head = head[:boundary]
    return head.rstrip(), True


def text_sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def split_paragraphs(text: str) -> list[tuple[str, bool]]:
    """Абзацы как (текст, это_блок_кода). Блок ``` ... ``` — один абзац, пустые строки внутри не делят."""
    result: list[tuple[str, bool]] = []
    prose: list[str] = []

    def flush_prose() -> None:
        joined = "\n".join(prose)
        prose.clear()
        for part in _BLANK_LINE.split(f"\n{joined}\n"):
            stripped = part.strip()
            if stripped:
                result.append((stripped, False))

    fence: str | None = None
    block: list[str] = []
    for line in text.split("\n"):
        match = _FENCE.match(line)
        if fence is None:
            # По CommonMark в info string открывающего забора из ` нет обратных кавычек.
            if match and not (match.group(1)[0] == "`" and "`" in match.group(2)):
                flush_prose()
                fence = match.group(1)
                block = [line]
            else:
                prose.append(line)
            continue
        block.append(line)
        if (
            match
            and match.group(1)[0] == fence[0]
            and len(match.group(1)) >= len(fence)
            and not match.group(2).strip()
        ):
            result.append(("\n".join(block), True))
            fence = None
            block = []
    if fence is not None:  # незакрытый блок: до конца текста
        result.append(("\n".join(block), True))
    flush_prose()
    return result


def _lemma(word: str, cache: dict[str, str]) -> str:
    key = word.lower()
    cached = cache.get(key)
    if cached is None:
        base = key[:-2] if key.endswith(("'s", "’s")) and len(key) > 3 else key
        cached = simplemma.lemmatize(base, lang="en").lower()
        cache[key] = cached
    return cached


def _tokenize_prose(paragraph: str, cache: dict[str, str]) -> list[Token]:
    tokens: list[Token] = []
    plain: list[str] = []

    def flush_plain() -> None:
        if plain:
            tokens.append(Token("".join(plain)))
            plain.clear()

    for match in _TOKEN.finditer(paragraph):
        kind = match.lastgroup
        value = match.group()
        if kind in ("inline", "ident"):
            flush_plain()
            tokens.append(Token(value, kind="code"))
        elif kind == "word" and value.isascii():
            flush_plain()
            tokens.append(Token(value, lemma=_lemma(value, cache)))
        else:
            plain.append(value)
    flush_plain()
    return tokens


def tokenize(text: str, max_bytes: int = MAX_TEXT_BYTES) -> TokenizedText:
    """Нормализует, обрезает до лимита и разбивает на абзацы токенов."""
    clean, truncated = truncate_text(normalize_text(text), max_bytes)
    cache: dict[str, str] = {}
    paragraphs = [
        [Token(chunk, kind="code")] if is_code else _tokenize_prose(chunk, cache)
        for chunk, is_code in split_paragraphs(clean)
    ]
    return TokenizedText(
        text=clean,
        text_sha256=text_sha256(clean),
        truncated=truncated,
        paragraphs=paragraphs,
    )
