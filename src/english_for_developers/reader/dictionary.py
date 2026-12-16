"""Офлайн-словарь читалки: разбор TSV, слияние источников, идемпотентная загрузка.

IT-глоссарий стоит выше Wiktionary: его значения идут первыми, остальные места
(до трёх) добирает Wiktionary. Загрузка заменяет таблицу целиком в одной
транзакции и пропускается, если хеш файлов совпал с сохранённым.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import re
from dataclasses import dataclass
from pathlib import Path

from sqlalchemy import delete, func, insert, select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from english_for_developers.storage.models import DictionaryEntry, DictionaryVersion

GLOSSARY_FILE = "glossary.tsv"
WIKTIONARY_FILE = "wiktionary.tsv.gz"
FORMAT_VERSION = 1
MAX_MEANINGS = 3
MAX_LEMMA_LENGTH = 64
MAX_TRANSLATION_LENGTH = 200
SMOKE_LEMMA = "branch"
SMOKE_TRANSLATION = "ветка"
SMOKE_WIKTIONARY_LEMMA = "bite"  # нет в глоссарии: перевод только из Викисловаря

_LEMMA = re.compile(r"[a-z]+(?:['-][a-z]+)*")
_CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]")
_IMPORT_LOCK_KEY = 7_300_307  # pg_advisory_xact_lock: два деплоя не грузят словарь одновременно


@dataclass(frozen=True, slots=True)
class Meaning:
    translation: str
    source: str


@dataclass(frozen=True, slots=True)
class DictionaryFiles:
    glossary: bytes
    wiktionary: bytes | None


@dataclass(frozen=True, slots=True)
class PreparedDictionary:
    rows: list[dict[str, object]]
    sha256: str


@dataclass(frozen=True, slots=True)
class ImportResult:
    sha256: str
    entries: int
    imported: bool


def read_files(directory: Path) -> DictionaryFiles:
    glossary = (directory / GLOSSARY_FILE).read_bytes()
    wiktionary_path = directory / WIKTIONARY_FILE
    wiktionary = wiktionary_path.read_bytes() if wiktionary_path.exists() else None
    return DictionaryFiles(glossary, wiktionary)


def parse_tsv(raw: str, *, label: str) -> dict[str, list[str]]:
    """`lemma<TAB>перевод[<TAB>перевод…]`; `#` — комментарий. Любая ошибка — ValueError."""
    entries: dict[str, list[str]] = {}
    for number, line in enumerate(raw.split("\n"), start=1):
        line = line.removesuffix("\r")
        if not line.strip() or line.startswith("#"):
            continue
        where = f"{label}:{number}"
        lemma, *translations = line.split("\t")
        if not _LEMMA.fullmatch(lemma) or len(lemma) > MAX_LEMMA_LENGTH:
            raise ValueError(f"{where}: bad lemma {lemma!r}")
        if lemma in entries:
            raise ValueError(f"{where}: duplicate lemma {lemma!r}")
        if not 1 <= len(translations) <= MAX_MEANINGS:
            raise ValueError(f"{where}: expected 1-{MAX_MEANINGS} translations")
        for translation in translations:
            if (
                not translation.strip()
                or translation != translation.strip()
                or len(translation) > MAX_TRANSLATION_LENGTH
                or _CONTROL.search(translation)
            ):
                raise ValueError(f"{where}: bad translation {translation!r}")
        if len({t.casefold() for t in translations}) != len(translations):
            raise ValueError(f"{where}: repeated translation")
        entries[lemma] = translations
    return entries


def prepare(files: DictionaryFiles) -> PreparedDictionary:
    """Разбор и слияние один раз; хеш считается по итоговым строкам, а не по байтам файлов."""
    rows = build_rows(files)
    payload = json.dumps([FORMAT_VERSION, rows], ensure_ascii=False, sort_keys=True)
    return PreparedDictionary(rows, hashlib.sha256(payload.encode("utf-8")).hexdigest())


def build_rows(files: DictionaryFiles) -> list[dict[str, object]]:
    glossary = parse_tsv(files.glossary.decode("utf-8"), label=GLOSSARY_FILE)
    wiktionary: dict[str, list[str]] = {}
    if files.wiktionary is not None:
        raw = gzip.decompress(files.wiktionary).decode("utf-8")
        wiktionary = parse_tsv(raw, label=WIKTIONARY_FILE)
    rows: list[dict[str, object]] = []
    for lemma in sorted(glossary.keys() | wiktionary.keys()):
        meanings = [Meaning(t, "glossary") for t in glossary.get(lemma, [])]
        seen = {m.translation.casefold() for m in meanings}
        for translation in wiktionary.get(lemma, []):
            if len(meanings) == MAX_MEANINGS:
                break
            if translation.casefold() not in seen:
                seen.add(translation.casefold())
                meanings.append(Meaning(translation, "wiktionary"))
        rows.extend(
            {"lemma": lemma, "rank": rank, "translation": m.translation, "source": m.source}
            for rank, m in enumerate(meanings, start=1)
        )
    return rows


def import_dictionary(session: Session, files: DictionaryFiles) -> ImportResult:
    """Заменяет словарь целиком; вызывающий владеет транзакцией."""
    prepared = prepare(files)  # валидация до любой записи
    rows, sha256 = prepared.rows, prepared.sha256
    session.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": _IMPORT_LOCK_KEY})
    current = session.scalar(
        select(DictionaryVersion.content_sha256).where(DictionaryVersion.id == 1)
    )
    stored = session.scalar(select(func.count()).select_from(DictionaryEntry))
    if current == sha256 and stored == len(rows):
        return ImportResult(sha256, len(rows), imported=False)
    session.execute(delete(DictionaryEntry))
    for start in range(0, len(rows), 5000):
        session.execute(insert(DictionaryEntry), rows[start : start + 5000])
    session.execute(
        pg_insert(DictionaryVersion)
        .values(id=1, content_sha256=sha256)
        .on_conflict_do_update(
            index_elements=[DictionaryVersion.id], set_={"content_sha256": sha256}
        )
    )
    return ImportResult(sha256, len(rows), imported=True)


def lookup(session: Session, lemma: str) -> list[Meaning]:
    rows = session.execute(
        select(DictionaryEntry.translation, DictionaryEntry.source)
        .where(DictionaryEntry.lemma == lemma.lower())
        .order_by(DictionaryEntry.rank)
    )
    return [Meaning(translation, source) for translation, source in rows]


def smoke_check(session: Session, *, expect_wiktionary: bool = False) -> None:
    """Деплой падает, если словарь пуст, глоссарий не стоит первым или нет данных Викисловаря."""
    meanings = lookup(session, SMOKE_LEMMA)
    if not meanings or meanings[0].translation != SMOKE_TRANSLATION:
        raise ValueError(f"dictionary smoke failed: {SMOKE_LEMMA!r} -> {meanings!r}")
    if expect_wiktionary:
        only = lookup(session, SMOKE_WIKTIONARY_LEMMA)
        if not only or any(m.source != "wiktionary" for m in only):
            raise ValueError(f"dictionary smoke failed: {SMOKE_WIKTIONARY_LEMMA!r} -> {only!r}")
