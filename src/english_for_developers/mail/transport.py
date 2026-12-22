"""One SMTP delivery, outside any database transaction."""

import smtplib
import socket
import ssl
from email.message import EmailMessage
from threading import Timer

from english_for_developers.email_settings import EmailSettings

SOCKET_TIMEOUT = 10
# Well below the two-minute lease: a slow server cannot outlive the claim.
DEADLINE = 45.0


def _abort(client: smtplib.SMTP) -> None:
    if client.sock is not None:
        try:
            client.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass


def send(
    settings: EmailSettings, to_email: str, subject: str, body: str, *, deadline: float = DEADLINE
) -> None:
    """Deliver one plain-text letter or raise."""
    message = EmailMessage()
    message["From"] = settings.mail_from
    message["To"] = to_email
    message["Subject"] = subject
    message.set_content(body)

    host, port = settings.smtp_host, settings.smtp_port
    client = (
        smtplib.SMTP_SSL(host, port, timeout=SOCKET_TIMEOUT, context=ssl.create_default_context())
        if settings.smtp_tls == "ssl"
        else smtplib.SMTP(host, port, timeout=SOCKET_TIMEOUT)
    )
    timer = Timer(deadline, _abort, (client,))
    timer.start()
    try:
        if settings.smtp_tls == "starttls":
            client.starttls(context=ssl.create_default_context())
        if settings.smtp_user:
            client.login(settings.smtp_user, settings.smtp_password)
        client.send_message(message)
    finally:
        timer.cancel()
        # The letter is accepted or not by now; a failing QUIT must not resend it.
        try:
            client.quit()
        except (OSError, smtplib.SMTPException):
            client.close()
