"""Boards and call links: routes of the teacher and the student (migration 0013)."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, BrokenBarrierError
from time import sleep
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, event, text
from sqlalchemy.exc import IntegrityError

from english_for_developers.accounts import roles
from english_for_developers.storage.mentor_models import LinkStudent
from tests.integration.test_email_schema import _migrate, _rows, scratch  # noqa: F401
from tests.integration.test_teacher_students import (
    _link,
    _sign_in,
    _teacher,
    _user,
)
from tests.integration.test_teacher_students import client as students_client

client = students_client

PATH = "/api/v1/account/teacher/links"
LEARNING = "/api/v1/account/learning"
URL = "https://zoom.test/j/1?pwd=topsecret"


def _create(client: TestClient, headers: dict[str, str], kind: str, title: str = "T") -> str:
    response = client.post(
        PATH, headers=headers, json={"kind": kind, "title": title, "url": f"{URL}-{title.strip()}"}
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def _assign(client: TestClient, headers: dict[str, str], link_id: str, *students: UUID):
    body = {"student_ids": [str(student) for student in students]}
    return client.put(f"{PATH}/{link_id}/students", headers=headers, json=body)


def _assigned(client: TestClient) -> dict[str, set[str]]:
    return {row["id"]: set(row["student_ids"]) for row in client.get(PATH).json()["links"]}


def _count(engine: Engine, table: str) -> int:
    with engine.connect() as connection:
        return connection.execute(text(f"SELECT count(*) FROM {table}")).scalar_one()


def test_teacher_manages_links_and_the_student_sees_them(
    client: TestClient, test_engine: Engine
) -> None:
    teacher_id, headers = _teacher(client, test_engine, teacher_name="Анна")
    first, second = _user(test_engine), _user(test_engine)
    _link(test_engine, teacher_id, first)
    _link(test_engine, teacher_id, second)
    board = _create(client, headers, "board", "  Доска  ")
    call = _create(client, headers, "call", "Звонок")

    both = _assign(client, headers, board, first, second, first)
    assert both.status_code == 200
    assert sorted(both.json()["student_ids"]) == sorted([str(first), str(second)])
    assert _assign(client, headers, call, first).status_code == 200
    renamed = client.patch(f"{PATH}/{board}", headers=headers, json={"title": "Miro"})
    moved = client.patch(f"{PATH}/{board}", headers=headers, json={"url": "https://miro.test/"})
    assert renamed.json()["title"] == "Miro"
    assert (moved.json()["title"], moved.json()["url"]) == ("Miro", "https://miro.test/")
    listed = client.get(PATH)
    assert [row["kind"] for row in listed.json()["links"]] == ["board", "call"]
    assert listed.headers["cache-control"] == "no-store"

    _sign_in(client, test_engine, first)
    seen = client.get(LEARNING)
    assert seen.headers["cache-control"] == "no-store"
    assert seen.json() == {
        "teachers": [
            {
                "teacher_name": "Анна",
                "call": {"id": call, "title": "Звонок", "url": f"{URL}-Звонок"},
                "boards": [{"id": board, "title": "Miro", "url": "https://miro.test/"}],
            }
        ]
    }
    _sign_in(client, test_engine, second)
    assert client.get(LEARNING).json()["teachers"][0]["call"] is None

    headers = _sign_in(client, test_engine, teacher_id)
    assert _assign(client, headers, board).json()["student_ids"] == []
    assert client.delete(f"{PATH}/{call}", headers=headers).status_code == 204
    assert _assigned(client) == {board: set()}
    assert _count(test_engine, "link_students") == 0


def test_a_new_call_link_replaces_the_previous_one_of_that_teacher_only(
    client: TestClient, test_engine: Engine
) -> None:
    other_id, other = _teacher(client, test_engine)
    first, second = _user(test_engine), _user(test_engine)
    _link(test_engine, other_id, first)
    foreign = _create(client, other, "call")
    _assign(client, other, foreign, first)
    teacher_id, headers = _teacher(client, test_engine)
    _link(test_engine, teacher_id, first)
    _link(test_engine, teacher_id, second)
    board, old, new = (_create(client, headers, kind) for kind in ("board", "call", "call"))
    _assign(client, headers, board, first)
    _assign(client, headers, old, first, second)

    assert _assign(client, headers, new, first).status_code == 200

    assert _assigned(client) == {board: {str(first)}, old: {str(second)}, new: {str(first)}}
    _sign_in(client, test_engine, other_id)
    assert _assigned(client) == {foreign: {str(first)}}


def test_foreign_links_and_students_are_not_found(client: TestClient, test_engine: Engine) -> None:
    other_id, other = _teacher(client, test_engine)
    stranger = _user(test_engine)
    _link(test_engine, other_id, stranger)
    foreign = _create(client, other, "board")
    _assign(client, other, foreign, stranger)
    teacher_id, headers = _teacher(client, test_engine)
    mine = _create(client, headers, "board")

    assert _assigned(client) == {mine: set()}
    for target in (foreign, str(uuid4())):
        for response in (
            client.patch(f"{PATH}/{target}", headers=headers, json={"title": "Х"}),
            client.delete(f"{PATH}/{target}", headers=headers),
            _assign(client, headers, target),
        ):
            assert (response.status_code, response.json()["code"]) == (404, "link_not_found")
    for student in (stranger, uuid4()):
        response = _assign(client, headers, mine, student)
        assert (response.status_code, response.json()["code"]) == (404, "student_not_found")
    assert _count(test_engine, "link_students") == 1


def test_bad_bodies_are_refused_and_never_echo_the_link(
    client: TestClient, test_engine: Engine, caplog: pytest.LogCaptureFixture
) -> None:
    _, headers = _teacher(client, test_engine)
    link_id = _create(client, headers, "call")
    good = {"kind": "call", "title": "T", "url": URL}
    bad = [{"url": "http://topsecret.test"}, {"title": " "}, {"title": "a\nb"}]
    bad += [{"title": "x" * 81}, {"extra": URL}]

    responses = [client.post(PATH, headers=headers, json=good | {"kind": "topsecret"})]
    for change in bad:
        responses.append(client.post(PATH, headers=headers, json=good | change))
        responses.append(client.patch(f"{PATH}/{link_id}", headers=headers, json=change))
    for body in ({}, {"kind": "board"}, {"title": None}):
        responses.append(client.patch(f"{PATH}/{link_id}", headers=headers, json=body))

    for response in responses:
        assert response.status_code == 422
        assert "topsecret" not in response.text
    assert "topsecret" not in caplog.text
    assert _count(test_engine, "links") == 1


@pytest.mark.parametrize("case", ["anonymous", "student", "origin", "csrf"])
def test_requests_that_must_not_pass(client: TestClient, test_engine: Engine, case: str) -> None:
    _, headers = _teacher(client, test_engine)
    link_id = _create(client, headers, "board")
    if case == "anonymous":
        client.cookies.clear()
    elif case == "student":
        headers = _sign_in(client, test_engine, _user(test_engine))
    else:
        name = "Origin" if case == "origin" else "X-CSRF-Token"
        headers = headers | {name: "wrong"}

    responses = [
        client.post(PATH, headers=headers, json={"kind": "board", "title": "T", "url": URL}),
        client.patch(f"{PATH}/{link_id}", headers=headers, json={"title": "Х"}),
        client.delete(f"{PATH}/{link_id}", headers=headers),
        _assign(client, headers, link_id),
    ]
    if case in {"anonymous", "student"}:
        responses.append(client.get(PATH))
    if case == "anonymous":
        responses.append(client.get(LEARNING))

    for response in responses:
        assert response.status_code == (401 if case == "anonymous" else 403)
    assert _count(test_engine, "links") == 1


def test_removed_students_and_revoked_teachers_lose_their_links(
    client: TestClient, test_engine: Engine
) -> None:
    teacher_id, headers = _teacher(client, test_engine)
    student = _user(test_engine)
    _link(test_engine, teacher_id, student)
    link_id = _create(client, headers, "call")
    _assign(client, headers, link_id, student)

    _sign_in(client, test_engine, student)
    with test_engine.begin() as connection:
        connection.execute(
            text("UPDATE users SET role = 'student' WHERE id = :id"), {"id": teacher_id}
        )
    assert client.get(LEARNING).json() == {"teachers": []}
    with test_engine.begin() as connection:
        connection.execute(
            text("UPDATE users SET role = :role WHERE id = :id"),
            {"id": teacher_id, "role": roles.TEACHER},
        )

    headers = _sign_in(client, test_engine, teacher_id)
    path = f"/api/v1/account/teacher/students/{student}"
    assert client.delete(path, headers=headers).status_code == 204
    assert _assigned(client) == {link_id: set()}


def test_a_teacher_has_at_most_50_links(client: TestClient, test_engine: Engine) -> None:
    _, headers = _teacher(client, test_engine)
    for number in range(49):
        _create(client, headers, "board", str(number))
    ready = Barrier(2)

    def meet(*_args: object) -> None:
        # Both requests meet after the count unless the second one is held back.
        if _args[2].startswith("INSERT INTO links "):
            try:
                ready.wait(timeout=1)
            except BrokenBarrierError:
                pass

    body = {"kind": "board", "title": "T", "url": URL}
    event.listen(Engine, "before_cursor_execute", meet)
    try:
        with ThreadPoolExecutor(max_workers=2) as executor:
            futures = [
                executor.submit(client.post, PATH, headers=headers, json=body) for _ in range(2)
            ]
            responses = [future.result(timeout=20) for future in futures]
    finally:
        event.remove(Engine, "before_cursor_execute", meet)

    assert sorted(response.status_code for response in responses) == [201, 409]
    assert "links_limit_reached" in "".join(response.text for response in responses)
    assert _count(test_engine, "links") == 50


def test_two_call_links_assigned_at_once_leave_one(client: TestClient, test_engine: Engine) -> None:
    teacher_id, headers = _teacher(client, test_engine)
    student = _user(test_engine)
    _link(test_engine, teacher_id, student)
    links = [_create(client, headers, "call", title) for title in ("a", "b")]
    ready = Barrier(2)

    def meet(*_args: object) -> None:
        try:
            ready.wait(timeout=1)
        except BrokenBarrierError:
            pass

    event.listen(LinkStudent, "before_insert", meet)
    try:
        with ThreadPoolExecutor(max_workers=2) as executor:
            futures = [executor.submit(_assign, client, headers, link, student) for link in links]
            statuses = [future.result(timeout=20).status_code for future in futures]
    finally:
        event.remove(LinkStudent, "before_insert", meet)

    assert statuses == [200, 200]
    assert _count(test_engine, "link_students") == 1


@pytest.mark.parametrize(
    ("removal", "error"),
    [("links", "link_not_found"), ("teacher_students", "student_not_found")],
)
def test_assigning_during_a_removal_answers_not_found(
    client: TestClient, test_engine: Engine, removal: str, error: str
) -> None:
    teacher_id, headers = _teacher(client, test_engine)
    student = _user(test_engine)
    _link(test_engine, teacher_id, student)
    link_id = _create(client, headers, "board")

    with ThreadPoolExecutor(max_workers=1) as executor:
        with test_engine.begin() as connection:
            connection.execute(text(f"DELETE FROM {removal}"))
            future = executor.submit(_assign, client, headers, link_id, student)
            sleep(0.5)  # let the request reach the row before the removal commits
        response = future.result(timeout=20)

    assert (response.status_code, response.json()["code"]) == (404, error)


def test_the_database_allows_one_call_link_per_student(
    client: TestClient, test_engine: Engine
) -> None:
    teacher_id, headers = _teacher(client, test_engine)
    student = _user(test_engine)
    _link(test_engine, teacher_id, student)
    first, second = (_create(client, headers, "call") for _ in range(2))
    _assign(client, headers, first, student)

    insert = text("INSERT INTO link_students VALUES (:link, :teacher, :student, :kind)")
    row = {"link": second, "teacher": teacher_id, "student": student}
    # The same kind is taken; another kind does not match the link.
    for kind, constraint in (
        ("call", "uq_link_students_one_call"),
        ("board", "fk_link_students_link_id_links"),
    ):
        with pytest.raises(IntegrityError) as exc, test_engine.begin() as connection:
            connection.execute(insert, row | {"kind": kind})
        assert exc.value.orig.diag.constraint_name == constraint


def test_migration_adds_and_drops_the_tables(scratch: Engine) -> None:  # noqa: F811
    query = "SELECT to_regclass('links') IS NOT NULL, to_regclass('link_students') IS NOT NULL"
    _migrate("head")
    assert _rows(scratch, query) == [(True, True)]
    _migrate("0012_teacher_students", down=True)
    assert _rows(scratch, query) == [(False, False)]
    _migrate("head")
    assert _rows(scratch, query) == [(True, True)]
