"""The worker of the delivery test: the real app and task, a fake download."""

import os
import signal

from english_for_developers.jobs.app import app
from english_for_developers.reader import fetch


def _import_from_url(url: str) -> tuple[str, str]:
    if url.endswith("/kill"):
        os.kill(os.getpid(), signal.SIGKILL)  # Like the kernel out of memory.
    if url.endswith("/refused"):
        raise fetch.FetchError("not_html")
    if url.endswith("/broken"):
        raise RuntimeError("synthetic")
    return "Title", "First paragraph.\n\nSecond paragraph."


fetch.import_from_url = _import_from_url
# A spawned child (macOS) imports only what the configuration names.
app.conf.imports = (__name__,)
