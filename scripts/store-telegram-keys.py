"""Install a public JWKS received from the trusted deployment SSH key on stdin."""

import json
import os
import sys
import tempfile
from pathlib import Path

directory = Path(__file__).resolve().parents[1] / "deploy" / "telegram-keys"
raw = sys.stdin.buffer.read(65537)
if len(raw) > 65536:
    sys.exit("JWKS exceeds size limit")
keys = json.loads(raw)["keys"]
rsa_keys = [
    key
    for key in keys
    if isinstance(key, dict)
    and key.get("alg") == "RS256"
    and key.get("kty") == "RSA"
    and all(isinstance(key.get(field), str) and key[field] for field in ("n", "e", "kid"))
]
if not rsa_keys:
    sys.exit("JWKS has no RS256 signing key")

directory.mkdir(exist_ok=True)
directory.chmod(0o755)
with tempfile.NamedTemporaryFile(dir=directory, delete=False) as file:
    try:
        file.write(json.dumps({"keys": rsa_keys}).encode())
        file.flush()
        os.fchmod(file.fileno(), 0o644)
        os.replace(file.name, directory / "jwks.json")
    finally:
        Path(file.name).unlink(missing_ok=True)
