"""The overall delivery deadline."""

import socket
import time
from collections.abc import Iterator
from contextlib import contextmanager
from threading import Event, Thread

import pytest

from english_for_developers.email_settings import EmailSettings
from english_for_developers.mail.transport import send


@contextmanager
def _trickling_server() -> Iterator[int]:
    """Greets, then answers EHLO one line at a time and never finishes."""
    listener = socket.create_server(("127.0.0.1", 0))
    done = Event()

    def serve() -> None:
        connection, _ = listener.accept()
        with connection:
            connection.sendall(b"220 slow\r\n")
            while not done.wait(0.05):
                try:
                    connection.sendall(b"250-still here\r\n")
                except OSError:
                    return

    thread = Thread(target=serve, daemon=True)
    thread.start()
    try:
        yield listener.getsockname()[1]
    finally:
        done.set()
        thread.join(timeout=5)
        listener.close()


def test_a_trickling_server_cannot_outlive_the_deadline() -> None:
    with _trickling_server() as port:
        settings = EmailSettings(
            smtp_host="127.0.0.1", smtp_port=port, smtp_tls="none", mail_from="a@example.test"
        )
        started = time.monotonic()
        with pytest.raises(OSError):
            send(settings, "b@example.test", "subject", "body", deadline=0.5)
        assert time.monotonic() - started < 5
