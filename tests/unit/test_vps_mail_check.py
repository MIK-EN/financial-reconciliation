"""`vps-job.sh mail-check` with a fake docker that returns the counted row."""

import os
import shutil
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "vps-job.sh"


def _check(
    tmp_path: Path, row: str, *, docker: str | None = None
) -> subprocess.CompletedProcess[str]:
    repo = tmp_path / "repo"
    (repo / "scripts").mkdir(parents=True, exist_ok=True)
    shutil.copy(SCRIPT, repo / "scripts" / "vps-job.sh")
    (repo / ".env.production").write_text("POSTGRES_USER=u\nPOSTGRES_DB=d\nMAIL_DAILY_CAP=100\n")
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    fake = bin_dir / "docker"
    fake.write_text(f"#!/bin/sh\n{docker or f"echo '{row}'"}\n")
    fake.chmod(0o755)
    return subprocess.run(
        [str(repo / "scripts" / "vps-job.sh"), "mail-check"],
        env={"PATH": f"{bin_dir}:{os.environ['PATH']}", "LOCK_DIR": str(tmp_path)},
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )


def test_a_healthy_queue_is_reported(tmp_path: Path) -> None:
    result = _check(tmp_path, "2 30 0 10 5")
    assert result.returncode == 0, result.stderr
    assert "mail ok: queued=2 oldest=30s dead=0 signup=10/80 reset=5/20" in result.stdout


@pytest.mark.parametrize(
    "row",
    ["1 301 0 0 0", "0 0 1 0 0", "0 0 0 65 0", "0 0 0 0 17"],
    ids=["old-letter", "dead-letter", "signup-limit", "reset-limit"],
)
def test_each_problem_raises_an_alert(tmp_path: Path, row: str) -> None:
    result = _check(tmp_path, row)
    assert result.returncode == 1 and "mail ALERT" in result.stdout


def test_no_numbers_is_an_error(tmp_path: Path) -> None:
    assert _check(tmp_path, "").returncode == 1


def test_the_job_runs_the_deployed_images(tmp_path: Path) -> None:
    (tmp_path / "repo").mkdir()
    (tmp_path / "repo" / ".deployed-sha").write_text("abc123\n")
    result = _check(tmp_path, "0 0 0 0 0", docker='echo "$BACKEND_IMAGE" >&2; echo "0 0 0 0 0"')
    assert "ghcr.io/mik-en/efd-backend:abc123" in result.stderr
