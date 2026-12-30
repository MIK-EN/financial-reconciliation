"""Role, student code, the profile route and the server command (migration 0011)."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from threading import Barrier
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from english_for_developers.accounts import roles
from english_for_developers.cli import main
from english_for_developers.storage.models import User
from tests.integration import test_registration as registration
from tests.integration.test_email_schema import _migrate, _rows, scratch  # noqa: F401

registration_client = registration.registration_client

PROFILE_PATH = "/api/v1/account/profile"


def _account(client: TestClient) -> UUID:
    headers, run = registration._complete(client)
    result = registration._register(client, headers, run)
    assert result.status_code == 201
    return UUID(result.json()["user_id"])


def _user(engine: Engine, **fields: object) -> UUID:
    user_id = uuid4()
    with Session(engine) as db, db.begin():
        db.add(User(id=user_id, created_at=datetime.now(UTC), **fields))
    return user_id


def _stored(engine: Engine, user_id: UUID) -> tuple[str, str | None, str | None]:
    with Session(engine) as db:
        row = db.execute(
            select(User.role, User.student_code, User.teacher_name).where(User.id == user_id)
        ).one()
    return row.role, row.student_code, row.teacher_name


def test_profile_needs_a_signed_in_account(registration_client: TestClient) -> None:
    response = registration_client.get(PROFILE_PATH)

    assert response.status_code == 401
    assert response.json()["code"] == "authentication_required"


def test_profile_returns_a_student_with_a_stable_code(
    registration_client: TestClient, test_engine: Engine
) -> None:
    user_id = _account(registration_client)
    assert _stored(test_engine, user_id) == ("student", None, None)

    first = registration_client.get(PROFILE_PATH)
    second = registration_client.get(PROFILE_PATH)

    assert first.status_code == 200
    assert first.headers["cache-control"] == "no-store"
    code = first.json()["student_code"]
    assert first.json() == second.json() == {"role": "student", "student_code": code}
    assert len(code) == 8
    assert set(code) <= set(roles.CODE_ALPHABET)
    assert not set(roles.CODE_ALPHABET) & set("0O1I")
    assert _stored(test_engine, user_id)[1] == code


def test_profile_shows_the_role_from_the_database(
    registration_client: TestClient, test_engine: Engine
) -> None:
    user_id = _account(registration_client)
    with Session(test_engine) as db, db.begin():
        roles.set_role(db, user_id, roles.TEACHER)

    assert registration_client.get(PROFILE_PATH).json()["role"] == "teacher"


def test_a_taken_code_is_generated_again(
    test_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    _user(test_engine, student_code="AAAAAAAA")
    user_id = _user(test_engine)
    codes = iter(["AAAAAAAA", "BBBBBBBB"])
    monkeypatch.setattr(roles, "new_code", lambda: next(codes))

    with Session(test_engine) as db, db.begin():
        assert roles.ensure_student_code(db, user_id) == "BBBBBBBB"
    assert _stored(test_engine, user_id)[1] == "BBBBBBBB"


def test_an_existing_code_is_never_replaced(test_engine: Engine) -> None:
    user_id = _user(test_engine, student_code="CCCCCCCC")

    with Session(test_engine) as db, db.begin():
        assert roles.ensure_student_code(db, user_id) == "CCCCCCCC"


def test_two_requests_at_once_get_the_same_code(
    test_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    user_id = _user(test_engine)
    # Both have seen "no code yet" when they reach the UPDATE.
    ready = Barrier(2, timeout=10)
    generate = roles.new_code

    def wait_then_generate() -> str:
        ready.wait()
        return generate()

    monkeypatch.setattr(roles, "new_code", wait_then_generate)

    def request() -> str:
        with Session(test_engine) as db, db.begin():
            db.execute(text("SET LOCAL statement_timeout = '15s'"))
            return roles.ensure_student_code(db, user_id)

    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = [executor.submit(request) for _ in range(2)]
        codes = [future.result(timeout=25) for future in futures]

    assert codes[0] == codes[1] == _stored(test_engine, user_id)[1]


def test_an_unknown_role_is_rejected_by_the_database(test_engine: Engine) -> None:
    with pytest.raises(IntegrityError) as exc:
        _user(test_engine, role="admin")

    assert exc.value.orig.diag.constraint_name == "ck_users_role_valid"


@pytest.fixture
def cli_database(test_engine: Engine, monkeypatch: pytest.MonkeyPatch) -> Engine:
    monkeypatch.setenv("DATABASE_URL", test_engine.url.render_as_string(hide_password=False))
    return test_engine


@pytest.mark.parametrize(
    ("flag", "value"),
    [
        ("--code", " abcdefgh "),
        ("--username", "Tutor_One"),
        ("--email", "Tutor@Example.Test"),
    ],
)
def test_command_grants_and_revokes_the_teacher_role(
    cli_database: Engine, capsys: pytest.CaptureFixture[str], flag: str, value: str
) -> None:
    user_id = _user(
        cli_database,
        student_code="ABCDEFGH",
        username="tutor_one",
        password_hash="hash",
        email="tutor@example.test",
        email_verified_at=datetime.now(UTC),
    )
    bystander = _user(cli_database)

    assert main(["users", "teacher", "grant", flag, value, "--name", " Анна "]) == 0
    assert _stored(cli_database, user_id) == ("teacher", "ABCDEFGH", "Анна")
    assert _stored(cli_database, bystander) == ("student", None, None)

    # Granting again without a name keeps the one already set.
    assert main(["users", "teacher", "grant", flag, value]) == 0
    assert _stored(cli_database, user_id)[2] == "Анна"

    assert main(["users", "teacher", "revoke", flag, value]) == 0
    assert _stored(cli_database, user_id) == ("student", "ABCDEFGH", "Анна")
    output = capsys.readouterr()
    assert str(user_id) in output.out
    assert output.err == ""
    assert "example.test" not in output.out.lower()
    assert "tutor_one" not in output.out.lower()


@pytest.mark.parametrize(
    ("flag", "value"),
    [
        ("--code", "ZZZZZZZZ"),
        ("--username", "nobody_here"),
        ("--email", "nobody@example.test"),
    ],
)
def test_command_fails_for_an_unknown_user(
    cli_database: Engine, capsys: pytest.CaptureFixture[str], flag: str, value: str
) -> None:
    user_id = _user(cli_database)

    assert main(["users", "teacher", "grant", flag, value]) == 2

    output = capsys.readouterr()
    assert output.out == ""
    assert output.err == "error: User was not found\n"
    assert _stored(cli_database, user_id)[0] == "student"


def test_command_rejects_a_blank_teacher_name(
    cli_database: Engine, capsys: pytest.CaptureFixture[str]
) -> None:
    user_id = _user(cli_database, student_code="ABCDEFGH")

    assert main(["users", "teacher", "grant", "--code", "ABCDEFGH", "--name", "  "]) == 2
    assert capsys.readouterr().err.startswith("error:")
    assert _stored(cli_database, user_id) == ("student", "ABCDEFGH", None)


@pytest.mark.parametrize(
    "selector",
    [[], ["--code", "A", "--username", "b"]],
    ids=["none", "two"],
)
def test_command_needs_exactly_one_selector(selector: list[str]) -> None:
    with pytest.raises(SystemExit) as exc:
        main(["users", "teacher", "grant", *selector])

    assert exc.value.code == 2


def test_migration_makes_existing_accounts_students(scratch: Engine) -> None:  # noqa: F811
    _migrate("0010_word_activity")
    with scratch.begin() as connection:
        connection.execute(
            text("INSERT INTO users (id, created_at) VALUES (gen_random_uuid(), now())")
        )
    query = "SELECT role, student_code, teacher_name FROM users"
    _migrate("head")
    assert _rows(scratch, query) == [("student", None, None)]
    _migrate("0010_word_activity", down=True)
    _migrate("head")
    assert _rows(scratch, query) == [("student", None, None)]
