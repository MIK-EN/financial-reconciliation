"""Собирает content/dictionary/wiktionary.tsv.gz из дампа kaikki.org (английский Викисловарь).

Запуск вручную, дамп в репозиторий не кладётся:
    uv run python scripts/build_dictionary.py kaikki.org-dictionary-English.jsonl

Источник данных: Wiktionary (CC BY-SA 4.0), извлечение kaikki.org (wiktextract).
Берутся только английские леммы из строчных букв и их русские переводы (до трёх,
в порядке появления). Результат детерминирован: сортировка + gzip без метки времени.
"""

from __future__ import annotations

import argparse
import gzip
import json
import re
import sys
from collections.abc import Iterable
from pathlib import Path

MAX_MEANINGS = 3
MAX_TRANSLATION_LENGTH = 200
_LEMMA = re.compile(r"[a-z]+(?:['-][a-z]+)*")
_TRANSLATION = re.compile(r"[^\x00-\x1f\x7f-\x9f\u2028\u2029]+")
DEFAULT_OUTPUT = Path(__file__).parents[1] / "content" / "dictionary" / "wiktionary.tsv.gz"


def extract(lines: Iterable[str]) -> dict[str, list[str]]:
    entries: dict[str, list[str]] = {}
    for line in lines:
        if not line.strip():
            continue
        entry = json.loads(line)
        word = entry.get("word", "")
        if entry.get("lang_code") != "en" or not _LEMMA.fullmatch(word) or len(word) > 64:
            continue
        found: list[str] = entries.get(word, [])
        # В актуальных дампах переводы лежат в senses[].translations; в старых — на верхнем уровне.
        items = [
            *(i for sense in entry.get("senses", []) for i in sense.get("translations", [])),
            *entry.get("translations", []),
        ]
        for item in items:
            # Ударение (U+0301) снимаем: «ве́тка» и «ветка» — одно значение.
            translation = str(item.get("word", "")).replace("\u0301", "").strip()
            if (
                item.get("lang_code") == "ru"
                and translation
                and len(translation) <= MAX_TRANSLATION_LENGTH
                and _TRANSLATION.fullmatch(translation)
                and translation.casefold() not in {t.casefold() for t in found}
                and len(found) < MAX_MEANINGS
            ):
                found.append(translation)
        if found:
            entries[word] = found
    return entries


def render(entries: dict[str, list[str]]) -> bytes:
    body = "".join(f"{word}\t" + "\t".join(entries[word]) + "\n" for word in sorted(entries))
    return gzip.compress(body.encode("utf-8"), compresslevel=9, mtime=0)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("dump", type=Path, help="kaikki.org JSONL (English)")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args(argv)
    with args.dump.open(encoding="utf-8") as handle:
        entries = extract(handle)
    if not entries:
        print("error: no Russian translations found; is the dump format current?", file=sys.stderr)
        return 1
    args.output.write_bytes(render(entries))
    print(f"wrote {len(entries)} lemmas to {args.output}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
