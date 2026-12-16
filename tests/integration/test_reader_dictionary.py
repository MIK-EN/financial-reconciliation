import gzip
import os
from pathlib import Path

import pytest
from sqlalchemy import delete, func, select

from english_for_developers.cli import main
from english_for_developers.reader.dictionary import (
    DictionaryFiles,
    import_dictionary,
    lookup,
    prepare,
    read_files,
    smoke_check,
)
from english_for_developers.storage.models import DictionaryEntry, DictionaryVersion

DICTIONARY_DIR = Path(__file__).parents[2] / "content" / "dictionary"


def _files(glossary: str, wiktionary: str | None = None) -> DictionaryFiles:
    return DictionaryFiles(
        glossary.encode(), gzip.compress(wiktionary.encode()) if wiktionary is not None else None
    )


def test_import_is_idempotent_and_lookup_orders_meanings(db_session) -> None:
    files = _files("branch\tветка\n", "branch\tветвь\tфилиал\nrun\tбежать\n")
    first = import_dictionary(db_session, files)
    again = import_dictionary(db_session, files)
    assert (first.imported, again.imported) == (True, False)
    assert db_session.scalar(select(func.count()).select_from(DictionaryEntry)) == 4
    meanings = lookup(db_session, "Branch")
    assert [(m.translation, m.source) for m in meanings] == [
        ("ветка", "glossary"),
        ("ветвь", "wiktionary"),
        ("филиал", "wiktionary"),
    ]
    assert lookup(db_session, "missing") == []


def test_changed_files_replace_entries_and_version(db_session) -> None:
    import_dictionary(db_session, _files("branch\tветка\nold\tстарый\n"))
    changed = _files("branch\tветка\nnew\tновый\n")
    assert import_dictionary(db_session, changed).imported
    assert lookup(db_session, "old") == []
    assert lookup(db_session, "new")[0].translation == "новый"
    assert db_session.get(DictionaryVersion, 1).content_sha256 == prepare(changed).sha256


def test_invalid_files_leave_existing_dictionary_untouched(db_session) -> None:
    import_dictionary(db_session, _files("branch\tветка\n"))
    with pytest.raises(ValueError):
        import_dictionary(db_session, _files("Bad\tx\n"))
    assert lookup(db_session, "branch")[0].translation == "ветка"


def test_smoke_check_passes_on_committed_dictionary_and_fails_otherwise(db_session) -> None:
    with pytest.raises(ValueError, match="smoke"):
        smoke_check(db_session)
    import_dictionary(db_session, _files("branch\tветвь\n"))
    with pytest.raises(ValueError, match="smoke"):
        smoke_check(db_session)
    import_dictionary(db_session, read_files(DICTIONARY_DIR))
    smoke_check(db_session, expect_wiktionary=True)
    assert lookup(db_session, "bite")[0].source == "wiktionary"
    assert lookup(db_session, "warn")[0].translation == "предупреждать"
    import_dictionary(db_session, _files("branch\tветка\n"))
    with pytest.raises(ValueError, match="smoke"):
        smoke_check(db_session, expect_wiktionary=True)


def test_cli_import_is_idempotent(monkeypatch, capsys) -> None:
    monkeypatch.setenv("DATABASE_URL", os.environ["TEST_DATABASE_URL"])
    assert main(["dictionary", "import", str(DICTIONARY_DIR)]) == 0
    assert capsys.readouterr().out.startswith("imported dictionary")
    assert main(["dictionary", "import", str(DICTIONARY_DIR)]) == 0
    assert capsys.readouterr().out.startswith("unchanged dictionary")


def test_cli_import_without_branch_in_glossary_fails_smoke_and_rolls_back(
    monkeypatch, tmp_path, capsys, db_session
) -> None:
    monkeypatch.setenv("DATABASE_URL", os.environ["TEST_DATABASE_URL"])
    (tmp_path / "glossary.tsv").write_text("run\tбежать\n", encoding="utf-8")
    assert main(["dictionary", "import", str(tmp_path)]) == 2
    assert "smoke" in capsys.readouterr().err
    assert db_session.scalar(select(func.count()).select_from(DictionaryEntry)) == 0


def test_unchanged_hash_with_damaged_table_reimports(db_session) -> None:
    files = _files("branch\tветка\nrun\tбежать\n")
    import_dictionary(db_session, files)
    db_session.execute(delete(DictionaryEntry).where(DictionaryEntry.lemma == "run"))
    assert import_dictionary(db_session, files).imported
    assert lookup(db_session, "run")[0].translation == "бежать"
