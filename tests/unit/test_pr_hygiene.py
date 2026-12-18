import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "ci" / "pr-hygiene.sh"


def hygiene(mode: str, stdin: str) -> subprocess.CompletedProcess[str]:
    assert SCRIPT.is_file(), f"Script does not exist: {SCRIPT}"
    return subprocess.run(
        ["bash", str(SCRIPT), mode], input=stdin, capture_output=True, text=True, check=False
    )


def warnings(result: subprocess.CompletedProcess[str]) -> list[str]:
    return [line for line in result.stdout.splitlines() if line.startswith("::warning")]


def numstat(added: int, deleted: int = 0, path: str = "src/app.py") -> str:
    return f"{added}\t{deleted}\t{path}\n"


@pytest.mark.parametrize(
    ("added", "deleted", "expected"), [(600, 0, 0), (601, 0, 1), (300, 300, 0), (300, 301, 1)]
)
def test_size_threshold_is_600_lines(added: int, deleted: int, expected: int) -> None:
    result = hygiene("size", numstat(added, deleted))
    assert result.returncode == 0
    assert len(warnings(result)) == expected


def test_size_ignores_lock_files_screenshots_and_binary() -> None:
    data = (
        numstat(500) + numstat(9000, 0, "uv.lock") + numstat(9000, 0, "frontend/package-lock.json")
    )
    data += numstat(9000, 0, "docs/screenshots/a.png") + "-\t-\timage.png\n"
    assert warnings(hygiene("size", data)) == []


@pytest.mark.parametrize(
    ("path", "lines", "expected"),
    [
        ("src/english_for_developers/a.py", 300, 0),
        ("src/english_for_developers/a.py", 301, 1),
        ("frontend/src/Thing.tsx", 301, 1),
        ("tests/unit/test_a.py", 400, 0),
        ("tests/unit/test_a.py", 401, 1),
        ("frontend/e2e/flow.spec.ts", 400, 0),
        ("frontend/e2e/flow.spec.ts", 401, 1),
        ("frontend/e2e/helpers/session.ts", 350, 0),
        ("frontend/e2e/helpers/session.ts", 401, 1),
    ],
)
def test_file_limits_by_kind(path: str, lines: int, expected: int) -> None:
    result = hygiene("files", f"{lines}\t{path}\n")
    assert result.returncode == 0
    assert len(warnings(result)) == expected


@pytest.mark.parametrize(
    "path",
    [
        "frontend/src/styles.css",
        "frontend/src/App.tsx",
        "frontend/src/cabinet/Cabinet.tsx",
        "frontend/src/Landing.tsx",
        "frontend/e2e/reader-flow.spec.ts",
    ],
)
def test_debt_files_are_not_reported(path: str) -> None:
    assert warnings(hygiene("files", f"5000\t{path}\n")) == []


def test_binary_numstat_line_is_skipped_not_fatal() -> None:
    result = hygiene("size", "-\t-\timage.png\n" + numstat(601))
    assert len(warnings(result)) == 1
    assert "::notice" not in result.stdout


def test_non_source_files_are_not_reported() -> None:
    data = "5000\tdocs/big.md\n5000\tcontent/lessons.json\n5000\tuv.lock\n"
    assert warnings(hygiene("files", data)) == []


@pytest.mark.parametrize(
    "message",
    [
        "feat: x\n\nCo-authored-by: Someone <a@b.c>",
        "feat: x\n\nco-authored-by: Someone <a@b.c>",
        "fix: made with Claude",
        "fix: Codex suggestion",
        "fix: OpenAI client",
    ],
)
def test_forbidden_commit_message_is_reported(message: str) -> None:
    result = hygiene("messages", message)
    assert result.returncode == 0
    assert len(warnings(result)) == 1


def test_claude_directory_path_is_not_an_assistant_name() -> None:
    assert warnings(hygiene("messages", "docs: update .claude/agents/reviewer.md")) == []
    assert len(warnings(hygiene("messages", "Co-Authored-By: Claude <x@y.z>"))) == 1
    assert len(warnings(hygiene("messages", "docs: ask Claude"))) == 1


def test_clean_commit_message_passes() -> None:
    assert warnings(hygiene("messages", "feat: add login\n\nExplain the flow.")) == []


def test_unknown_mode_never_fails() -> None:
    result = hygiene("bogus", "")
    assert result.returncode == 0
    assert warnings(result) == []
