"""`users teacher grant|revoke`: the only way to hand out the teacher role."""

import argparse
import os

from english_for_developers.accounts import roles
from english_for_developers.storage.database import make_session_factory

_SELECTORS = ("code", "username", "email")


def add_users_parser(groups: "argparse._SubParsersAction[argparse.ArgumentParser]") -> None:
    users = groups.add_parser("users", help="manage accounts")
    commands = users.add_subparsers(dest="command", required=True)
    teacher = commands.add_parser("teacher", help="grant or revoke the teacher role")
    actions = teacher.add_subparsers(dest="action", required=True)
    for action in ("grant", "revoke"):
        parser = actions.add_parser(action)
        selector = parser.add_mutually_exclusive_group(required=True)
        for name in _SELECTORS:
            selector.add_argument(f"--{name}")
        if action == "grant":
            parser.add_argument("--name", help="name the students will see")


def run_users_command(args: argparse.Namespace) -> int:
    name = getattr(args, "name", None)
    if name is not None:
        name = name.strip()
        if not name:
            raise ValueError("Teacher name must not be blank")
    by, value = next(
        (key, getattr(args, key)) for key in _SELECTORS if getattr(args, key) is not None
    )
    database_url = os.environ.get("DATABASE_URL")
    if not database_url:
        raise ValueError("Set DATABASE_URL before managing users")
    role = roles.TEACHER if args.action == "grant" else roles.STUDENT
    with make_session_factory(database_url).begin() as session:
        user_id = roles.find_user_id(session, by, value)
        if user_id is None:
            raise ValueError("User was not found")
        roles.set_role(session, user_id, role, name)
    # No login or address in the output: it may end up in a server log.
    print(f"role={role} user_id={user_id}")
    return 0
