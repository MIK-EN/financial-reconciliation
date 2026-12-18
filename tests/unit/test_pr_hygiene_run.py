import os
import subprocess
from pathlib import Path

import pytest

from tests.unit.gitrepo import ENV, commit, git, init_repo, write

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "ci" / "pr-hygiene.sh"


def lines(count: int) -> str:
    return "x = 1\n" * count


def run(repo: Path, base: str) -> subprocess.CompletedProcess[str]:
    assert SCRIPT.is_file(), f"Script does not exist: {SCRIPT}"
    result = subprocess.run(
        ["bash", str(SCRIPT), "run", base],
        cwd=repo,
        env={**os.environ, **ENV},
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0
    return result


def warnings(result: subprocess.CompletedProcess[str]) -> list[str]:
    return [line for line in result.stdout.splitlines() if line.startswith("::warning")]


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    init_repo(tmp_path, {"src/small.py": lines(10)})
    git(tmp_path, "checkout", "-q", "-b", "feature")
    return tmp_path


def test_small_clean_pr_has_no_warnings(repo: Path) -> None:
    write(repo, {"src/new.py": lines(20)})
    commit(repo, "feat: add module")
    result = run(repo, "main")
    assert warnings(result) == []
    assert "::notice" not in result.stdout


def test_forbidden_commit_message_is_reported(repo: Path) -> None:
    write(repo, {"src/new.py": lines(20)})
    commit(repo, "feat: add\n\nCo-authored-by: Someone <a@b.c>")
    assert len(warnings(run(repo, "main"))) == 1


def test_oversized_new_file_is_reported(repo: Path) -> None:
    write(repo, {"src/big.py": lines(301)})
    commit(repo, "feat: big")
    assert len(warnings(run(repo, "main"))) == 1


def test_modified_file_grown_over_limit_is_reported(repo: Path) -> None:
    write(repo, {"src/small.py": lines(301)})
    commit(repo, "feat: grow")
    assert len(warnings(run(repo, "main"))) == 1


def test_deleted_file_is_not_a_problem(repo: Path) -> None:
    (repo / "src/small.py").unlink()
    commit(repo, "refactor: remove")
    assert warnings(run(repo, "main")) == []


def test_oversized_pr_is_reported(repo: Path) -> None:
    write(repo, {f"src/m{i}.py": lines(200) for i in range(4)})
    commit(repo, "feat: many")
    assert len(warnings(run(repo, "main"))) == 1


def test_changes_that_landed_in_base_after_branching_are_not_counted(repo: Path) -> None:
    git(repo, "checkout", "-q", "main")
    write(repo, {f"src/later{i}.py": lines(200) for i in range(4)})
    commit(repo, "feat: landed on main")
    git(repo, "checkout", "-q", "feature")
    write(repo, {"src/new.py": lines(20)})
    commit(repo, "feat: small")
    assert warnings(run(repo, "main")) == []


def test_messages_of_commits_already_in_base_are_not_checked(repo: Path) -> None:
    git(repo, "checkout", "-q", "main")
    write(repo, {"src/other.py": lines(5)})
    commit(repo, "feat: by Claude")
    git(repo, "checkout", "-q", "feature")
    write(repo, {"src/new.py": lines(20)})
    commit(repo, "feat: clean")
    assert warnings(run(repo, "main")) == []


def test_git_failure_is_a_notice_not_a_failure(repo: Path) -> None:
    result = run(repo, "no-such-ref")
    assert warnings(result) == []
    assert "::notice" in result.stdout
