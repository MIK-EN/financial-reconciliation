"""Teacher and student links: routes and the table (migration 0012)."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from threading import Barrier, BrokenBarrierError
from time import sleep
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, event, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from english_for_developers.accounts import roles
from english_for_developers.accounts.sessions import hash_session_token
from english_for_developers.storage.mentor_models import TeacherStudent
from english_for_developers.storage.models import BrowserSession, User
from tests.integration import test_onboarding_http_flow as flow
from tests.integration.test_email_schema import _migrate, _rows, scratch  # noqa: F401

client = flow.onboarding_client

PATH = "/api/v1/account/teacher/students"


def _user(engine: Engine, **fields: object) -> UUID:
    user_id = uuid4()
    with Session(engine) as db, db.begin():
        db.add(User(id=user_id, created_at=datetime.now(UTC), **fields))
    return user_id


def _sign_in(client: TestClient, engine: Engine, user_id: UUID) -> dict[str, str]:
    token = uuid4().hex
    now = datetime.now(UTC)
    with Session(engine) as db, db.begin():
        db.add(
            BrowserSession(
                id=uuid4(),
                kind="authenticated",
                token_hash=hash_session_token(token),
                user_id=user_id,
                csrf_secret="csrf-secret",
                created_at=now,
                expires_at=now + timedelta(days=1),
            )
        )
    client.cookies.set("eds_auth_dev", token)
    return {"Origin": "http://testserver", "X-CSRF-Token": "csrf-secret"}


def _teacher(client: TestClient, engine: Engine, **fields: object) -> tuple[UUID, dict[str, str]]:
    user_id = _user(engine, role=roles.TEACHER, **fields)
    return user_id, _sign_in(client, engine, user_id)


def _link(engine: Engine, teacher_id: UUID, student_id: UUID, name: str = "Ученик") -> None:
    with Session(engine) as db, db.begin():
        db.add(
            TeacherStudent(
                teacher_id=teacher_id,
                student_id=student_id,
                display_name=name,
                created_at=datetime.now(UTC),
            )
        )


def _links(engine: Engine) -> set[tuple[UUID, UUID, str]]:
    with Session(engine) as db:
        return {
            (row.teacher_id, row.student_id, row.display_name)
            for row in db.scalars(select(TeacherStudent))
        }


def test_teacher_adds_renames_lists_and_removes_a_student(
    client: TestClient, test_engine: Engine
) -> None:
    teacher_id, headers = _teacher(client, test_engine)
    student_id = _user(
        test_engine,
        student_code="ABCDEFGH",
        username="secret_login",
        password_hash="hash",
        email="secret@example.test",
        email_verified_at=datetime.now(UTC),
    )
    assert client.get(PATH).json() == {"students": []}

    added = client.post(
        PATH, headers=headers, json={"code": " abcdefgh ", "display_name": "  Иван  "}
    )
    assert added.status_code == 201
    assert added.json() == {"student_id": str(student_id), "display_name": "Иван"}

    renamed = client.patch(
        f"{PATH}/{student_id}", headers=headers, json={"display_name": "Иван Б."}
    )
    assert renamed.status_code == 200
    assert renamed.json() == {"student_id": str(student_id), "display_name": "Иван Б."}

    listed = client.get(PATH)
    assert listed.json() == {"students": [renamed.json()]}
    assert listed.headers["cache-control"] == "no-store"
    for response in (added, renamed, listed):
        assert "secret" not in response.text

    assert client.delete(f"{PATH}/{student_id}", headers=headers).status_code == 204
    assert client.get(PATH).json() == {"students": []}
    assert _links(test_engine) == set()


def test_a_student_may_have_several_teachers_who_see_only_their_own(
    client: TestClient, test_engine: Engine
) -> None:
    other_teacher = _user(test_engine, role=roles.TEACHER)
    student_id = _user(test_engine, student_code="ABCDEFGH")
    stranger = _user(test_engine)
    _link(test_engine, other_teacher, student_id, "Чужое имя")
    _link(test_engine, other_teacher, stranger)
    teacher_id, headers = _teacher(client, test_engine)

    assert client.get(PATH).json() == {"students": []}
    for target in (stranger, uuid4()):
        responses = (
            client.patch(f"{PATH}/{target}", headers=headers, json={"display_name": "Х"}),
            client.delete(f"{PATH}/{target}", headers=headers),
        )
        for response in responses:
            assert response.status_code == 404
            assert response.json()["code"] == "student_not_found"
    body = {"code": "ABCDEFGH", "display_name": "Моё имя"}
    assert client.post(PATH, headers=headers, json=body).status_code == 201
    assert client.delete(f"{PATH}/{student_id}", headers=headers).status_code == 204
    assert _links(test_engine) == {
        (other_teacher, student_id, "Чужое имя"),
        (other_teacher, stranger, "Ученик"),
    }


@pytest.mark.parametrize(
    ("code", "status", "error"),
    [
        ("ZZZZZZZZ", 404, "student_not_found"),
        ("short", 404, "student_not_found"),
        ("AB\x00DEFGH", 404, "student_not_found"),
        ("TEACHERR", 422, "own_code"),
        ("ABCDEFGH", 409, "student_already_added"),
    ],
)
def test_rejected_codes_add_nothing(
    client: TestClient, test_engine: Engine, code: str, status: int, error: str
) -> None:
    teacher_id, headers = _teacher(client, test_engine, student_code="TEACHERR")
    student_id = _user(test_engine, student_code="ABCDEFGH")
    _link(test_engine, teacher_id, student_id)

    response = client.post(PATH, headers=headers, json={"code": code, "display_name": "Другое"})

    assert (response.status_code, response.json()["code"]) == (status, error)
    assert _links(test_engine) == {(teacher_id, student_id, "Ученик")}


@pytest.mark.parametrize("name", ["", "   ", "x" * 81, "a\x00b", "a\nb", "a\x7fb", "a\x85b"])
def test_bad_names_are_rejected(client: TestClient, test_engine: Engine, name: str) -> None:
    teacher_id, headers = _teacher(client, test_engine)
    student_id = _user(test_engine, student_code="ABCDEFGH")

    added = client.post(PATH, headers=headers, json={"code": "ABCDEFGH", "display_name": name})
    assert added.status_code == 422

    _link(test_engine, teacher_id, student_id)
    renamed = client.patch(f"{PATH}/{student_id}", headers=headers, json={"display_name": name})
    assert renamed.status_code == 422
    assert _links(test_engine) == {(teacher_id, student_id, "Ученик")}


def test_a_name_of_80_characters_fits(client: TestClient, test_engine: Engine) -> None:
    _, headers = _teacher(client, test_engine)
    _user(test_engine, student_code="ABCDEFGH")

    body = {"code": "ABCDEFGH", "display_name": "я" * 80}
    assert client.post(PATH, headers=headers, json=body).status_code == 201


def _requests(client: TestClient, headers: dict[str, str], student_id: UUID) -> list:
    body = {"code": "ABCDEFGH", "display_name": "Имя"}
    return [
        client.post(PATH, headers=headers, json=body),
        client.patch(f"{PATH}/{student_id}", headers=headers, json={"display_name": "Имя"}),
        client.delete(f"{PATH}/{student_id}", headers=headers),
    ]


@pytest.mark.parametrize(
    ("case", "status", "error"),
    [
        ("anonymous", 401, "authentication_required"),
        ("student", 403, "teacher_required"),
        ("revoked", 403, "teacher_required"),
        ("origin", 403, "origin_not_allowed"),
        ("csrf", 403, "csrf_not_allowed"),
    ],
)
def test_requests_that_must_not_pass(
    client: TestClient, test_engine: Engine, case: str, status: int, error: str
) -> None:
    teacher_id, headers = _teacher(client, test_engine)
    student_id = _user(test_engine, student_code="ABCDEFGH")
    _link(test_engine, teacher_id, student_id)
    if case == "anonymous":
        client.cookies.clear()
    elif case == "student":
        headers = _sign_in(client, test_engine, _user(test_engine))
    elif case == "revoked":
        assert client.get(PATH).status_code == 200
        with Session(test_engine) as db, db.begin():
            roles.set_role(db, teacher_id, roles.STUDENT)
    elif case == "origin":
        headers = headers | {"Origin": "https://evil.example"}
    else:
        headers = headers | {"X-CSRF-Token": "wrong"}

    responses = _requests(client, headers, student_id)
    if case in {"anonymous", "student", "revoked"}:
        responses.append(client.get(PATH))

    for response in responses:
        assert (response.status_code, response.json()["code"]) == (status, error)
    assert _links(test_engine) == {(teacher_id, student_id, "Ученик")}


def _fill(engine: Engine, teacher_id: UUID, count: int) -> None:
    for _ in range(count):
        _link(engine, teacher_id, _user(engine))


def test_a_teacher_has_at_most_100_students(client: TestClient, test_engine: Engine) -> None:
    teacher_id, headers = _teacher(client, test_engine)
    _fill(test_engine, teacher_id, 99)
    # Another teacher's students do not count towards this limit.
    _fill(test_engine, _user(test_engine, role=roles.TEACHER), 2)
    _user(test_engine, student_code="ABCDEFGH")
    _user(test_engine, student_code="BCDEFGHJ")

    first = client.post(PATH, headers=headers, json={"code": "ABCDEFGH", "display_name": "100"})
    over = client.post(PATH, headers=headers, json={"code": "BCDEFGHJ", "display_name": "101"})

    assert first.status_code == 201
    assert (over.status_code, over.json()["code"]) == (409, "students_limit_reached")
    assert len(_links(test_engine)) == 102


def test_students_are_listed_in_the_order_they_were_added(
    client: TestClient, test_engine: Engine
) -> None:
    teacher_id, _ = _teacher(client, test_engine)
    names = ["Яна", "Борис", "Анна", "Глеб", "Вера"]
    for name in names:
        _link(test_engine, teacher_id, _user(test_engine), name)

    assert [row["display_name"] for row in client.get(PATH).json()["students"]] == names


def test_renaming_a_student_being_removed_answers_not_found(
    client: TestClient, test_engine: Engine
) -> None:
    teacher_id, headers = _teacher(client, test_engine)
    student_id = _user(test_engine)
    _link(test_engine, teacher_id, student_id)

    with ThreadPoolExecutor(max_workers=1) as executor:
        with test_engine.begin() as removal:
            removal.execute(text("DELETE FROM teacher_students"))
            future = executor.submit(
                client.patch,
                f"{PATH}/{student_id}",
                headers=headers,
                json={"display_name": "Поздно"},
            )
            sleep(0.5)  # let the request reach the row before the removal commits
        response = future.result(timeout=20)

    assert (response.status_code, response.json()["code"]) == (404, "student_not_found")


def test_two_additions_at_once_do_not_pass_the_limit(
    client: TestClient, test_engine: Engine
) -> None:
    teacher_id, headers = _teacher(client, test_engine)
    _fill(test_engine, teacher_id, 99)
    _user(test_engine, student_code="ABCDEFGH")
    _user(test_engine, student_code="BCDEFGHJ")
    # Both meet between the count and the INSERT, unless the second one is held back.
    ready = Barrier(2)

    def meet(*_args: object) -> None:
        try:
            ready.wait(timeout=1)
        except BrokenBarrierError:
            pass

    def add(code: str) -> int:
        body = {"code": code, "display_name": code}
        return client.post(PATH, headers=headers, json=body).status_code

    event.listen(TeacherStudent, "before_insert", meet)
    try:
        with ThreadPoolExecutor(max_workers=2) as executor:
            futures = [executor.submit(add, code) for code in ("ABCDEFGH", "BCDEFGHJ")]
            statuses = sorted(future.result(timeout=20) for future in futures)
    finally:
        event.remove(TeacherStudent, "before_insert", meet)

    assert statuses == [201, 409]
    assert len(_links(test_engine)) == 100


def test_the_database_refuses_a_teacher_as_their_own_student(test_engine: Engine) -> None:
    teacher_id = _user(test_engine, role=roles.TEACHER)

    with pytest.raises(IntegrityError) as exc:
        _link(test_engine, teacher_id, teacher_id)

    assert exc.value.orig.diag.constraint_name == "ck_teacher_students_not_self"


@pytest.mark.parametrize("side", ["teacher", "student"])
def test_a_linked_account_cannot_be_deleted(test_engine: Engine, side: str) -> None:
    users = {"teacher": _user(test_engine), "student": _user(test_engine)}
    _link(test_engine, users["teacher"], users["student"])

    with pytest.raises(IntegrityError), test_engine.begin() as connection:
        connection.execute(text("DELETE FROM users WHERE id = :id"), {"id": users[side]})


def test_migration_adds_and_drops_the_table(scratch: Engine) -> None:  # noqa: F811
    query = "SELECT to_regclass('teacher_students') IS NOT NULL"
    _migrate("head")
    assert _rows(scratch, query) == [(True,)]
    _migrate("0011_roles", down=True)
    assert _rows(scratch, query) == [(False,)]
    _migrate("head")
    assert _rows(scratch, query) == [(True,)]
