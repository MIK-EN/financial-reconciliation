import json
import os
import shutil
import subprocess
from pathlib import Path


def test_restricted_ssh_command_updates_only_valid_snapshots(tmp_path):
    scripts = tmp_path / "scripts"
    scripts.mkdir()
    (tmp_path / "deploy").mkdir()
    source = Path(__file__).resolve().parents[2] / "scripts"
    for name in ("vps-deploy.sh", "store-telegram-keys.py"):
        shutil.copy2(source / name, scripts / name)
    command = [str(scripts / "vps-deploy.sh")]
    env = os.environ | {"SSH_ORIGINAL_COMMAND": "refresh-telegram-keys"}
    key = {"kty": "RSA", "alg": "RS256", "kid": "id", "n": "modulus", "e": "AQAB"}
    data = {"keys": [key]}
    subprocess.run(command, env=env, input=json.dumps(data), text=True, check=True)
    file = tmp_path / "deploy/telegram-keys/jwks.json"
    assert json.loads(file.read_bytes()) == data
    assert file.stat().st_mode & 0o777 == 0o644
    before = file.stat().st_mtime_ns
    for invalid in ("{}", '{"keys":[]}', "x" * 65537):
        assert subprocess.run(command, env=env, input=invalid, text=True).returncode != 0
        assert json.loads(file.read_bytes()) == data
        assert file.stat().st_mtime_ns == before
