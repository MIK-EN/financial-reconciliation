import os
import subprocess
from pathlib import Path

import pytest

from tests.unit.gitrepo import ENV, commit, git, init_repo, write

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "ci" / "scope.sh"
CODE = "x = 1\n" * 30


def scope(repo: Path, event: str, base: str) -> str:
    assert SCRIPT.is_file(), f"Script does not exist: {SCRIPT}"
    result = subprocess.run(
        ["bash", str(SCRIPT), event, base],
        cwd=repo,
        env={**os.environ, **ENV},
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0
    return result.stdout.strip()


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    init_repo(tmp_path, {"src/app.py": CODE, "docs/a.md": "a\n", "content/lesson.md": "l\n"})
    return tmp_path


def base(repo: Path) -> str:
    return git(repo, "rev-parse", "HEAD")


def change(repo: Path, files: dict[str, str]) -> str:
    sha = base(repo)
    write(repo, files)
    commit(repo, "change")
    return sha


@pytest.mark.parametrize(
    ("files", "expected"),
    [
        ({"docs/b.md": "x\n"}, "false"),
        ({"docs/img.png": "x\n", "Tasks/t/spec.md": "x\n", ".claude/agents/r.md": "x\n"}, "false"),
        ({"CHANGELOG.md": "x\n", "docs/b.md": "x\n"}, "false"),
        ({"docs/файл.md": "x\n"}, "false"),
        ({"README.md": "x\n"}, "true"),
        ({"content/lesson.md": "changed\n"}, "true"),
        ({"frontend/README.md": "x\n"}, "true"),
        ({"src/app.py": CODE + "y = 2\n"}, "true"),
        ({"src/файл.py": CODE}, "true"),
        ({"docs/b.md": "x\n", "src/new.py": CODE}, "true"),
    ],
)
def test_pull_request_scope(repo: Path, files: dict[str, str], expected: str) -> None:
    sha = change(repo, files)
    assert scope(repo, "pull_request", sha) == f"code={expected}"


def test_rename_of_code_into_docs_is_code(repo: Path) -> None:
    sha = base(repo)
    (repo / "src/app.py").rename(repo / "docs/app.md")
    commit(repo, "rename")
    assert scope(repo, "pull_request", sha) == "code=true"


def test_deleting_code_is_code(repo: Path) -> None:
    sha = base(repo)
    (repo / "src/app.py").unlink()
    commit(repo, "delete")
    assert scope(repo, "pull_request", sha) == "code=true"


def test_push_is_always_full(repo: Path) -> None:
    sha = change(repo, {"docs/b.md": "x\n"})
    assert scope(repo, "push", sha) == "code=true"


@pytest.mark.parametrize("bad_base", ["", "deadbeef" * 5])
def test_missing_or_broken_base_is_full(repo: Path, bad_base: str) -> None:
    change(repo, {"docs/b.md": "x\n"})
    assert scope(repo, "pull_request", bad_base) == "code=true"


def test_empty_diff_is_full(repo: Path) -> None:
    assert scope(repo, "pull_request", base(repo)) == "code=true"


def test_ci_workflow_runs_heavy_steps_unless_scope_says_false() -> None:
    # A crashed scope.sh leaves `code` empty: heavy steps must still run, and the
    # detect step must run under `bash` (pipefail) so a crash is red, not silent.
    text = (Path(__file__).resolve().parents[2] / ".github/workflows/ci.yml").read_text()
    assert "steps.scope.outputs.code == 'true'" not in text
    assert text.count("steps.scope.outputs.code != 'false'") >= 3
    detect_steps = text.count("id: scope\n")
    assert detect_steps >= 3
    assert text.count("id: scope\n        shell: bash\n") == detect_steps
