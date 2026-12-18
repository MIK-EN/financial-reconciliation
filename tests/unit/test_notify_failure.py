import os
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "ci" / "notify-failure.sh"
FAKE_GH = """#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$GH_LOG"
if [ "$1 $2" = "issue list" ]; then
  [ -n "${GH_LIST_FAIL:-}" ] && exit 1
  cat "$GH_ISSUES"
fi
if [ "$1 $2" = "issue view" ]; then cat "${GH_VIEW:-/dev/null}"; fi
"""
SHA = "a" * 40


@pytest.fixture
def bin_dir(tmp_path: Path) -> Path:
    d = tmp_path / "bin"
    d.mkdir()
    gh = d / "gh"
    gh.write_text(FAKE_GH)
    gh.chmod(0o755)
    return d


def run(
    tmp_path: Path,
    bin_dir: Path,
    conclusion: str,
    issues: str = "",
    workflow: str = "Deploy",
    seen: str = "",
    list_fails: bool = False,
) -> list[str]:
    assert SCRIPT.is_file(), f"Script does not exist: {SCRIPT}"
    log = tmp_path / "gh.log"
    log.write_text("")
    issues_file = tmp_path / "issues.tsv"
    issues_file.write_text(issues)
    env = {
        **os.environ,
        "PATH": f"{bin_dir}:{os.environ['PATH']}",
        "GH_LOG": str(log),
        "GH_ISSUES": str(issues_file),
        "WORKFLOW_NAME": workflow,
        "CONCLUSION": conclusion,
        "HEAD_SHA": SHA,
        "RUN_URL": "https://github.com/o/r/actions/runs/1",
    }
    view = tmp_path / "view.txt"
    view.write_text(seen)
    env["GH_VIEW"] = str(view)
    if list_fails:
        env["GH_LIST_FAIL"] = "1"
    result = subprocess.run(["bash", str(SCRIPT)], env=env, check=False, capture_output=True)
    if list_fails:
        assert result.returncode != 0
    else:
        assert result.returncode == 0, result.stderr
    return [
        line
        for line in log.read_text().splitlines()
        if not line.startswith(("issue list", "issue view"))
    ]


def test_failure_without_open_issue_creates_one(tmp_path: Path, bin_dir: Path) -> None:
    calls = run(tmp_path, bin_dir, "failure")
    create = [c for c in calls if c.startswith("issue create")]
    assert len(create) == 1
    assert f"--title Deploy failed on {SHA}" in create[0]
    assert "--label ci-failure" in create[0]
    assert any(c.startswith("label create ci-failure") for c in calls)


def test_repeated_failure_comments_instead_of_duplicate(tmp_path: Path, bin_dir: Path) -> None:
    issues = f"7\tDeploy failed on {'b' * 40}\n"
    calls = run(tmp_path, bin_dir, "failure", issues)
    assert not any(c.startswith("issue create") for c in calls)
    assert any(c.startswith("issue comment 7") for c in calls)


def test_other_workflow_issue_is_not_reused(tmp_path: Path, bin_dir: Path) -> None:
    issues = "7\tRefresh Telegram signing keys failed on abc\n"
    calls = run(tmp_path, bin_dir, "failure", issues)
    assert any(c.startswith("issue create") for c in calls)


def test_success_closes_open_issue(tmp_path: Path, bin_dir: Path) -> None:
    issues = f"7\tDeploy failed on {'b' * 40}\n8\tOther failed on x\n"
    calls = run(tmp_path, bin_dir, "success", issues)
    assert [c.split()[:3] for c in calls if c.startswith("issue close")] == [
        ["issue", "close", "7"]
    ]


def test_success_without_open_issue_does_nothing(tmp_path: Path, bin_dir: Path) -> None:
    assert run(tmp_path, bin_dir, "success") == []


def test_cancelled_does_nothing(tmp_path: Path, bin_dir: Path) -> None:
    assert run(tmp_path, bin_dir, "cancelled", "7\tDeploy failed on x\n") == []


def test_list_failure_is_not_swallowed(tmp_path: Path, bin_dir: Path) -> None:
    calls = run(tmp_path, bin_dir, "failure", list_fails=True)
    assert not any(c.startswith("issue create") for c in calls)


def test_same_run_url_is_not_commented_twice(tmp_path: Path, bin_dir: Path) -> None:
    issues = f"7\tDeploy failed on {'b' * 40}\n"
    seen = "first\nRun: https://github.com/o/r/actions/runs/1\n"
    assert run(tmp_path, bin_dir, "failure", issues, seen=seen) == []


def test_new_run_url_is_commented(tmp_path: Path, bin_dir: Path) -> None:
    issues = f"7\tDeploy failed on {'b' * 40}\n"
    seen = "Run: https://github.com/o/r/actions/runs/99\n"
    calls = run(tmp_path, bin_dir, "failure", issues, seen=seen)
    assert any(c.startswith("issue comment 7") for c in calls)
