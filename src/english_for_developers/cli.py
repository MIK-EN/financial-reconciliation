"""Developer commands for validating and publishing onboarding content."""

import argparse
import json
import os
import sys
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy.exc import SQLAlchemyError

from english_for_developers.accounts.role_command import add_users_parser, run_users_command
from english_for_developers.content.importer import import_bundle
from english_for_developers.content.schema import ContentBundle
from english_for_developers.content.validation import validate_bundle
from english_for_developers.mail.command import run_mailer
from english_for_developers.reader.dictionary import (
    import_dictionary,
    prepare,
    read_files,
    smoke_check,
)
from english_for_developers.storage.cleanup import cleanup_expired_sessions
from english_for_developers.storage.database import make_session_factory
from english_for_developers.trainer.content import TrainerContent
from english_for_developers.trainer.importer import import_trainer


def _load_bundle(path: Path) -> ContentBundle:
    raw_content = json.loads(path.read_text(encoding="utf-8"))
    return validate_bundle(raw_content)


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m english_for_developers.cli")
    groups = parser.add_subparsers(dest="group", required=True)
    content = groups.add_parser("content", help="manage onboarding content")
    commands = content.add_subparsers(dest="command", required=True)

    validate = commands.add_parser("validate", help="validate a content JSON file")
    validate.add_argument("path", type=Path)

    publish = commands.add_parser("import", help="store and optionally activate a bundle")
    publish.add_argument("path", type=Path)
    publish.add_argument("--activate", action="store_true")
    publish.add_argument("--threshold-percent", type=int, default=20)

    trainer = groups.add_parser("trainer", help="manage trainer content")
    trainer_commands = trainer.add_subparsers(dest="command", required=True)
    for command in ("validate", "import"):
        trainer_command = trainer_commands.add_parser(command)
        trainer_command.add_argument("path", type=Path)
        if command == "import":
            trainer_command.add_argument("--activate", action="store_true")

    dictionary = groups.add_parser("dictionary", help="manage the reader dictionary")
    dictionary_commands = dictionary.add_subparsers(dest="command", required=True)
    for command in ("validate", "import"):
        dictionary_command = dictionary_commands.add_parser(command)
        dictionary_command.add_argument(
            "directory", type=Path, nargs="?", default=Path("content/dictionary")
        )

    mail = groups.add_parser("mail", help="send queued letters")
    mail.add_subparsers(dest="command", required=True).add_parser("run")

    sessions = groups.add_parser("sessions", help="manage browser sessions")
    session_commands = sessions.add_subparsers(dest="command", required=True)
    session_commands.add_parser("cleanup", help="delete anonymous onboarding data past retention")

    add_users_parser(groups)
    return parser


def _cleanup_sessions() -> int:
    database_url = os.environ.get("DATABASE_URL")
    if not database_url:
        raise ValueError("Set DATABASE_URL before cleaning up sessions")
    session_factory = make_session_factory(database_url)
    with session_factory.begin() as session:
        result = cleanup_expired_sessions(session, datetime.now(UTC))
    email = result.email
    print(
        f"cleanup completed: runs={result.runs} steps={result.steps} sessions={result.sessions} "
        f"pending={email.pending} resets={email.resets} throttle={email.throttle} "
        f"letters={email.letters} events={email.events}"
    )
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    try:
        if args.group == "sessions":
            return _cleanup_sessions()

        if args.group == "mail":
            return run_mailer()

        if args.group == "trainer":
            return _trainer_command(args)

        if args.group == "dictionary":
            return _dictionary_command(args)

        if args.group == "users":
            return run_users_command(args)

        bundle = _load_bundle(args.path)
        if args.command == "validate":
            print(f"valid {bundle.bundle_version} sha256:{bundle.content_hash}")
            return 0

        database_url = os.environ.get("DATABASE_URL")
        if not database_url:
            raise ValueError("Set DATABASE_URL before importing content")
        session_factory = make_session_factory(database_url)
        with session_factory.begin() as session:
            result = import_bundle(
                session,
                bundle,
                activate=args.activate,
                threshold_percent=args.threshold_percent,
            )
        action = "stored" if result.inserted else "unchanged"
        publication = " and activated" if result.activated else ""
        print(f"{action} {result.version}{publication}")
        return 0
    except (OSError, UnicodeError, json.JSONDecodeError, ValueError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    except SQLAlchemyError:
        print("error: database operation failed", file=sys.stderr)
        return 1


def _dictionary_command(args: argparse.Namespace) -> int:
    files = read_files(args.directory)
    if args.command == "validate":
        prepared = prepare(files)
        print(f"valid dictionary entries={len(prepared.rows)} sha256:{prepared.sha256}")
        return 0
    database_url = os.environ.get("DATABASE_URL")
    if not database_url:
        raise ValueError("Set DATABASE_URL before importing the dictionary")
    with make_session_factory(database_url).begin() as session:
        result = import_dictionary(session, files)
        smoke_check(session, expect_wiktionary=files.wiktionary is not None)
    action = "imported" if result.imported else "unchanged"
    print(f"{action} dictionary entries={result.entries} sha256:{result.sha256}")
    return 0


def _trainer_command(args: argparse.Namespace) -> int:
    content = TrainerContent.model_validate_json(args.path.read_text(encoding="utf-8"))
    if args.command == "validate":
        print(f"valid {content.version} sha256:{content.content_hash}")
        return 0
    database_url = os.environ.get("DATABASE_URL")
    if not database_url:
        raise ValueError("Set DATABASE_URL before importing content")
    with make_session_factory(database_url).begin() as session:
        result = import_trainer(session, content, activate=args.activate)
    action = "stored" if result.inserted else "unchanged"
    print(f"{action} {result.version}" + (" and activated" if result.activated else ""))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
