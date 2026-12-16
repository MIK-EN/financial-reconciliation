import gzip
import importlib.util
import json
import re
from pathlib import Path

import pytest

from english_for_developers.cli import main
from english_for_developers.reader.dictionary import (
    DictionaryFiles,
    build_rows,
    parse_tsv,
    prepare,
    read_files,
)

ROOT = Path(__file__).parents[2]
DICTIONARY_DIR = ROOT / "content" / "dictionary"
CATALOG = ROOT / "frontend" / "src" / "vocabulary" / "catalog.ts"


def _load_build_script():
    spec = importlib.util.spec_from_file_location(
        "build_dictionary", ROOT / "scripts" / "build_dictionary.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _files(glossary: str, wiktionary: str | None = None) -> DictionaryFiles:
    return DictionaryFiles(
        glossary.encode(), gzip.compress(wiktionary.encode()) if wiktionary is not None else None
    )


def test_committed_glossary_is_valid_and_puts_catalog_translations_first() -> None:
    rows = build_rows(read_files(DICTIONARY_DIR))
    first = {r["lemma"]: r["translation"] for r in rows if r["rank"] == 1}
    catalog = re.findall(r'^\s+\["([a-z]+)", "([^"]+)", "', CATALOG.read_text(), re.M)
    assert len(catalog) == 100
    for word, translation in catalog:
        assert first[word] == translation, word
    assert len(first) >= 250
    assert first["branch"] == "ветка"


@pytest.mark.parametrize(
    "line",
    [
        "Branch\tветка",  # прописная
        "two words\tдва",  # пробел в лемме
        "branch",  # нет перевода
        "branch\t",  # пустой перевод
        "branch\ta\tb\tc\td",  # больше трёх
        "branch\t ветка",  # пробел по краям
        "branch\tветка\tВЕТКА",  # повтор без учёта регистра
        "branch\tве\x00тка",  # управляющий символ
        "branch\t" + "я" * 201,  # длиннее 200
    ],
)
def test_parse_tsv_rejects_bad_lines(line: str) -> None:
    with pytest.raises(ValueError):
        parse_tsv(line, label="x")


def test_parse_tsv_rejects_duplicate_lemma_and_skips_comments() -> None:
    assert parse_tsv("# c\n\nbranch\tветка\n", label="x") == {"branch": ["ветка"]}
    with pytest.raises(ValueError, match="duplicate"):
        parse_tsv("branch\tветка\nbranch\tветвь\n", label="x")


def test_glossary_goes_first_and_wiktionary_fills_up_to_three_without_repeats() -> None:
    rows = build_rows(
        _files(
            "branch\tветка\n",
            "branch\tВетка\tветвь\tфилиал\nrun\tбежать\n",
        )
    )
    assert [(r["lemma"], r["rank"], r["translation"], r["source"]) for r in rows] == [
        ("branch", 1, "ветка", "glossary"),
        ("branch", 2, "ветвь", "wiktionary"),
        ("branch", 3, "филиал", "wiktionary"),
        ("run", 1, "бежать", "wiktionary"),
    ]


def test_hash_covers_merged_rows_not_file_bytes() -> None:
    base = prepare(_files("a\tб\n")).sha256
    assert base == prepare(_files("a\tб\n")).sha256
    assert base != prepare(_files("a\tв\n")).sha256
    assert base != prepare(_files("a\tб\n", "a\tг\n")).sha256
    # тот же результат слияния из другого набора файлов — тот же хеш
    assert prepare(_files("a\tб\n", "a\tб\n")).sha256 == base


def test_every_glossary_lemma_is_a_fixed_point_of_the_tokenizer_lemmatizer() -> None:
    from english_for_developers.reader.text import _lemma

    lemmas = parse_tsv((DICTIONARY_DIR / "glossary.tsv").read_text(encoding="utf-8"), label="g")
    moved = {w: _lemma(w, {}) for w in lemmas if _lemma(w, {}) != w}
    assert not moved, moved


@pytest.mark.parametrize("separator", ["\x85", "\u2028", "\x0b", "\x1c"])
def test_unusual_line_separators_are_rejected_in_translations(separator: str) -> None:
    with pytest.raises(ValueError):
        parse_tsv(f"branch\tве{separator}тка\n", label="x")


def test_crlf_files_parse() -> None:
    assert parse_tsv("branch\tветка\r\n", label="x") == {"branch": ["ветка"]}


def test_cli_validate_prints_entries_and_hash(capsys) -> None:
    assert main(["dictionary", "validate", str(DICTIONARY_DIR)]) == 0
    out = capsys.readouterr().out
    assert re.fullmatch(r"valid dictionary entries=\d+ sha256:[0-9a-f]{64}\n", out)


def test_cli_validate_reports_error_without_traceback(tmp_path, capsys) -> None:
    (tmp_path / "glossary.tsv").write_text("Bad\tx\n", encoding="utf-8")
    assert main(["dictionary", "validate", str(tmp_path)]) == 2
    assert capsys.readouterr().err.startswith("error:")


def test_cli_validate_missing_directory_is_error(tmp_path, capsys) -> None:
    assert main(["dictionary", "validate", str(tmp_path / "none")]) == 2
    assert capsys.readouterr().err.startswith("error:")


def test_build_script_extracts_lemmas_and_is_deterministic() -> None:
    script = _load_build_script()
    dump = [
        {
            "word": "branch",
            "lang_code": "en",
            "translations": [
                {"lang_code": "ru", "word": "ветка"},
                {"lang_code": "de", "word": "Ast"},
                {"lang_code": "ru", "word": "Ветка"},
                {"lang_code": "ru", "word": "ветвь"},
            ],
        },
        {
            "word": "branch",
            "lang_code": "en",
            "translations": [
                {"lang_code": "ru", "word": "филиал"},
                {"lang_code": "ru", "word": "отрасль"},
            ],
        },
        {
            "word": "Python",
            "lang_code": "en",
            "translations": [{"lang_code": "ru", "word": "питон"}],
        },
        {"word": "ветка", "lang_code": "ru", "translations": [{"lang_code": "ru", "word": "x"}]},
        {"word": "nothing", "lang_code": "en", "translations": []},
    ]
    entries = script.extract(json.dumps(item) + "\n" for item in dump)
    assert entries == {"branch": ["ветка", "ветвь", "филиал"]}
    assert script.extract(
        [
            json.dumps(
                {
                    "word": "tree",
                    "lang_code": "en",
                    "translations": [
                        {"lang_code": "ru", "word": "дерево"},
                        {"lang_code": "ru", "word": "дере\u0301во"},
                        {"lang_code": "ru", "word": "ра\u2028з"},
                        {"lang_code": "ru", "word": "ра\x85з"},
                    ],
                }
            )
        ]
    ) == {"tree": ["дерево"]}
    assert script.render(entries) == script.render(entries)
    assert gzip.decompress(script.render(entries)).decode() == "branch\tветка\tветвь\tфилиал\n"


def test_build_script_fails_on_dump_without_translations(tmp_path) -> None:
    script = _load_build_script()
    dump = tmp_path / "d.jsonl"
    dump.write_text('{"word": "branch", "lang_code": "en"}\n', encoding="utf-8")
    output = tmp_path / "out.tsv.gz"
    assert script.main([str(dump), "--output", str(output)]) == 1
    assert not output.exists()


def test_script_output_loads_through_the_parser(tmp_path) -> None:
    script = _load_build_script()
    entries = script.extract(
        [
            json.dumps(
                {
                    "word": "tree",
                    "lang_code": "en",
                    "translations": [{"lang_code": "ru", "word": "дерево"}],
                }
            )
        ]
    )
    rows = build_rows(DictionaryFiles(b"", script.render(entries)))
    assert [(r["lemma"], r["translation"]) for r in rows] == [("tree", "дерево")]


def test_build_script_reads_translations_from_senses() -> None:
    script = _load_build_script()
    entry = {
        "word": "branch",
        "lang_code": "en",
        "senses": [
            {
                "translations": [
                    {"lang_code": "de", "word": "Ast"},
                    {"lang_code": "ru", "word": "ветка"},
                ]
            },
            {"translations": [{"lang_code": "ru", "word": "филиал"}]},
        ],
    }
    assert script.extract([json.dumps(entry)]) == {"branch": ["ветка", "филиал"]}
