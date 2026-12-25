"""The article a reader gets back from an import: the text and its tokens."""

from english_for_developers.reader.text import Token, TokenizedText

MAX_TITLE_LENGTH = 300


def _token_json(token: Token) -> dict[str, str | None]:
    result: dict[str, str | None] = {"t": token.t, "lemma": token.lemma}
    if token.kind is not None:
        result["kind"] = token.kind
    return result


def paragraphs_json(paragraphs: list[list[Token]]) -> list[list[dict[str, str | None]]]:
    return [[_token_json(token) for token in paragraph] for paragraph in paragraphs]


def derive_title(text: str) -> str:
    for line in text.splitlines():
        line = line.strip().lstrip("#").strip()
        if line:
            return line[:80].rstrip()
    return ""


def article_json(
    result: TokenizedText, *, title: str, source_url: str | None, truncated: bool
) -> dict[str, object]:
    return {
        "title": title[:MAX_TITLE_LENGTH] or derive_title(result.text),
        "source_url": source_url,
        # Exactly the text that was tokenized: the client saves the article with it.
        "text": result.text,
        "text_sha256": result.text_sha256,
        "truncated": truncated,
        "paragraphs": paragraphs_json(result.paragraphs),
    }
