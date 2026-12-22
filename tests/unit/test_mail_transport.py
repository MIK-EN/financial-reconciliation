"""The overall delivery deadline and the recipient guard."""

import socket
import ssl
import time
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from ipaddress import ip_address
from pathlib import Path
from threading import Event, Thread

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from english_for_developers.email_settings import EmailSettings
from english_for_developers.mail import transport
from english_for_developers.mail.transport import send


def _self_signed(directory: Path) -> tuple[Path, Path]:
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "localhost")])
    now = datetime.now(UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(days=1))
        .not_valid_after(now + timedelta(days=1))
        .add_extension(
            x509.SubjectAlternativeName([x509.IPAddress(ip_address("127.0.0.1"))]), critical=False
        )
        .sign(key, hashes.SHA256())
    )
    cert_path, key_path = directory / "cert.pem", directory / "key.pem"
    cert_path.write_bytes(certificate.public_bytes(serialization.Encoding.PEM))
    key_path.write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    return cert_path, key_path


@pytest.fixture
def server_tls(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> ssl.SSLContext:
    """A server context, and a client that trusts exactly its certificate."""
    cert, key = _self_signed(tmp_path)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert, key)
    trusted = ssl.create_default_context(cafile=str(cert))
    monkeypatch.setattr(transport.ssl, "create_default_context", lambda: trusted)
    return context


@contextmanager
def _trickling_server(stall: str, tls: str, context: ssl.SSLContext) -> Iterator[int]:
    """A server that keeps one reply going forever: at the greeting, EHLO or QUIT."""
    listener = socket.create_server(("127.0.0.1", 0))
    done = Event()
    replies = {b"ehlo": b"250 ok", b"mail": b"250 ok", b"rcpt": b"250 ok", b"data": b"354 go"}

    def trickle(connection: socket.socket, code: bytes) -> None:
        # Gives up by itself, so a broken deadline fails the test instead of hanging it.
        give_up = time.monotonic() + 8
        while not done.wait(0.05) and time.monotonic() < give_up:
            connection.sendall(code + b"-still here\r\n")
        connection.shutdown(socket.SHUT_RDWR)

    def talk(connection: socket.socket, *, greet: bool, upgrade: bool) -> None:
        if greet:
            if stall == "greeting":
                return trickle(connection, b"220")
            connection.sendall(b"220 hi\r\n")
        with connection.makefile("rb") as lines:
            for line in lines:
                verb = line[:4].lower()
                if upgrade and verb == b"ehlo":
                    connection.sendall(b"250-hi\r\n250 STARTTLS\r\n")
                    continue
                if upgrade and verb == b"star":
                    connection.sendall(b"220 go\r\n")
                    secured = context.wrap_socket(connection, server_side=True)
                    with secured:
                        return talk(secured, greet=False, upgrade=False)
                if verb == stall.encode():
                    return trickle(connection, b"221" if stall == "quit" else b"250")
                connection.sendall(replies.get(verb, b"250 ok") + b"\r\n")
                if verb == b"data":
                    while lines.readline() not in (b".\r\n", b""):
                        pass
                    connection.sendall(b"250 queued\r\n")

    def serve() -> None:
        connection, _ = listener.accept()
        try:
            if tls == "ssl":
                connection = context.wrap_socket(connection, server_side=True)
            with connection:
                talk(connection, greet=True, upgrade=tls == "starttls")
        except OSError:
            pass

    thread = Thread(target=serve, daemon=True)
    thread.start()
    try:
        yield listener.getsockname()[1]
    finally:
        done.set()
        thread.join(timeout=5)
        listener.close()


def _send(port: int, tls: str) -> float:
    settings = EmailSettings(
        smtp_host="127.0.0.1", smtp_port=port, smtp_tls=tls, mail_from="a@example.test"
    )
    started = time.monotonic()
    send(settings, "b@example.test", "subject", "body", deadline=0.7)
    return time.monotonic() - started


@pytest.mark.parametrize("tls", ["none", "starttls", "ssl"])
@pytest.mark.parametrize("stall", ["greeting", "ehlo"])
def test_a_trickling_server_cannot_outlive_the_deadline(
    stall: str, tls: str, server_tls: ssl.SSLContext
) -> None:
    with _trickling_server(stall, tls, server_tls) as port:
        started = time.monotonic()
        with pytest.raises(OSError):
            _send(port, tls)
        assert time.monotonic() - started < 5


@pytest.mark.parametrize("tls", ["none", "starttls", "ssl"])
def test_an_accepted_letter_stays_accepted_when_quit_hangs(
    tls: str, server_tls: ssl.SSLContext
) -> None:
    with _trickling_server("quit", tls, server_tls) as port:
        assert _send(port, tls) < 5


@pytest.mark.parametrize(
    "address", ["group:b@example.test", "=?utf-8?q?c=40example.test=2c?=@example.test"]
)
def test_an_address_a_parser_would_rewrite_is_refused(address: str) -> None:
    settings = EmailSettings(
        smtp_host="127.0.0.1", smtp_port=1, smtp_tls="none", mail_from="a@example.test"
    )
    with pytest.raises(ValueError, match="recipient"):
        send(settings, address, "subject", "body")
