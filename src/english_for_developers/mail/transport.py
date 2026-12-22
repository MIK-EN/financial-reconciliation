"""One SMTP delivery, outside any database transaction."""

import smtplib
import socket
import ssl
from email.message import EmailMessage
from email.utils import formatdate, make_msgid, parseaddr
from threading import Lock, Timer
from typing import Any

from english_for_developers.email_settings import EmailSettings

SOCKET_TIMEOUT = 10
# Well below the two-minute lease: a slow server cannot outlive the claim.
# It starts to bite once connected; connecting is bounded by SOCKET_TIMEOUT per address.
DEADLINE = 45.0


class _Deadline:
    """Cut the connection when time is up, whatever the client is doing with it."""

    def __init__(self, seconds: float) -> None:
        self._lock = Lock()
        self._socket: socket.socket | None = None
        self._expired = False
        self._timer = Timer(seconds, self._expire)

    def __enter__(self) -> "_Deadline":
        self._timer.start()
        return self

    def __exit__(self, *_error: object) -> None:
        self._timer.cancel()
        with self._lock:
            if self._socket is not None:
                self._socket.close()
                self._socket = None

    def watch(self, connection: socket.socket) -> None:
        # A duplicate survives the TLS wrapper taking over the original socket.
        with self._lock:
            self._socket = connection.dup()
        if self._expired:
            self._cut()

    def _expire(self) -> None:
        self._expired = True
        self._cut()

    def _cut(self) -> None:
        with self._lock:
            if self._socket is not None:
                try:
                    self._socket.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass


class _Client(smtplib.SMTP):
    def __init__(self, deadline: _Deadline, *args: Any, **kwargs: Any) -> None:
        self._deadline = deadline
        super().__init__(*args, **kwargs)

    def _get_socket(self, host: str, port: int, timeout: float) -> socket.socket:
        # Watched from the first byte: the greeting is read before __init__ returns.
        connection: socket.socket = super()._get_socket(host, port, timeout)  # type: ignore[misc]
        self._deadline.watch(connection)
        return connection


class _SSLClient(smtplib.SMTP_SSL, _Client):
    def __init__(self, deadline: _Deadline, *args: Any, **kwargs: Any) -> None:
        self._deadline = deadline
        smtplib.SMTP_SSL.__init__(self, *args, **kwargs)


def send(
    settings: EmailSettings,
    to_email: str,
    subject: str,
    body: str,
    letter_id: str = "",
    *,
    deadline: float = DEADLINE,
) -> None:
    """Deliver one plain-text letter to exactly `to_email` or raise."""
    # smtplib parses envelope addresses too, so refuse one it would read differently.
    if parseaddr(to_email) != ("", to_email):
        raise ValueError("Unsupported recipient address")
    sender = parseaddr(settings.mail_from)[1]
    message = EmailMessage()
    message["From"] = settings.mail_from
    message["To"] = to_email
    if str(message["To"]) != to_email:
        raise ValueError("Unsupported recipient address")
    message["Subject"] = subject
    message["Date"] = formatdate()
    # Stable per letter, so a duplicate after a crash is recognisably the same one.
    message["Message-ID"] = (
        f"<{letter_id}@{sender.rpartition('@')[2]}>" if letter_id else make_msgid()
    )
    message.set_content(body, cte="base64")

    host, port = settings.smtp_host, settings.smtp_port
    with _Deadline(deadline) as guard:
        client: smtplib.SMTP = (
            _SSLClient(
                guard, host, port, timeout=SOCKET_TIMEOUT, context=ssl.create_default_context()
            )
            if settings.smtp_tls == "ssl"
            else _Client(guard, host, port, timeout=SOCKET_TIMEOUT)
        )
        try:
            if settings.smtp_tls == "starttls":
                client.starttls(context=ssl.create_default_context())
            if settings.smtp_user:
                client.login(settings.smtp_user, settings.smtp_password)
            # The envelope is explicit: the To header never picks the recipient.
            client.send_message(message, from_addr=sender, to_addrs=[to_email])
        finally:
            # The letter is accepted or not by now; a failing QUIT must not resend it.
            try:
                client.quit()
            except (OSError, smtplib.SMTPException):
                client.close()
