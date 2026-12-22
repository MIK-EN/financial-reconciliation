"""The `cli mail run` process."""

import logging
import os
import signal
from threading import Event
from types import FrameType

from english_for_developers.email_settings import EmailSettings
from english_for_developers.mail.worker import run
from english_for_developers.storage.database import make_session_factory


def run_mailer() -> int:
    database_url = os.environ.get("DATABASE_URL")
    if not database_url:
        raise ValueError("Set DATABASE_URL before sending mail")
    logging.basicConfig(format="%(asctime)s %(levelname)s %(message)s")
    logging.getLogger("english_for_developers").setLevel(logging.INFO)
    settings = EmailSettings.from_env()
    stop = Event()

    def request_stop(_signum: int, _frame: FrameType | None) -> None:
        stop.set()

    signal.signal(signal.SIGTERM, request_stop)
    signal.signal(signal.SIGINT, request_stop)
    run(make_session_factory(database_url), settings, stop)
    return 0
