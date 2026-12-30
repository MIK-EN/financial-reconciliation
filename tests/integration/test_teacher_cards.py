"""Card sets of a teacher and what the student sees (migration 0014)."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, BrokenBarrierError
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, event, text

from tests.integration.test_email_schema import _migrate, _rows, scratch  # noqa: F401
from tests.integration.test_teacher_links import _count
from tests.integration.test_teacher_students import _link, _sign_in, _teacher, _user
from tests.integration.test_teacher_students import client as students_client

client = students_client

PATH = "/api/v1/account/teacher/card-sets"
LEARNING = "/api/v1/account/learning/cards"
CARD = {"front": "cat", "back": "кот"}


def _set(client: TestClient, headers: dict[str, str], title: str = "Animals") -> str:
    response = client.post(PATH, headers=headers, json={"title": title})
    assert response.status_code == 201, response.text
    return response.json()["id"]


def _add(client: TestClient, headers: dict[str, str], set_id: str, front: str = "cat"):
    return client.post(f"{PATH}/{set_id}/cards", headers=headers, json=CARD | {"front": front})


def _assign(client: TestClient, headers: dict[str, str], set_id: str, *students: UUID):
    body = {"student_ids": [str(student) for student in students]}
    return client.put(f"{PATH}/{set_id}/students", headers=headers, json=body)


def _mutations(client: TestClient, headers: dict[str, str], set_id: str, card_id: str):
    return [
        client.patch(f"{PATH}/{set_id}", headers=headers, json={"title": "Х"}),
        client.delete(f"{PATH}/{set_id}", headers=headers),
        _add(client, headers, set_id, "dog"),
        client.patch(f"{PATH}/{set_id}/cards/{card_id}", headers=headers, json={"back": "Х"}),
        client.delete(f"{PATH}/{set_id}/cards/{card_id}", headers=headers),
        _assign(client, headers, set_id),
    ]


def test_teacher_manages_cards_and_the_student_sees_them(
    client: TestClient, test_engine: Engine
) -> None:
    teacher_id, headers = _teacher(client, test_engine)
    student, other = _user(test_engine), _user(test_engine)
    _link(test_engine, teacher_id, student)
    _link(test_engine, teacher_id, other)
    set_id = _set(client, headers, "  Animals ")
    added = _add(client, headers, set_id, " cat ")
    assert (added.status_code, added.json()["revision"]) == (201, 2)
    cat = added.json()["cards"][0]["id"]
    dog = _add(client, headers, set_id, "dog").json()["cards"][1]["id"]

    card = f"{PATH}/{set_id}/cards/{cat}"
    assert client.patch(card, headers=headers, json={"back": "кошка"}).json()["revision"] == 4
    assert client.patch(card, headers=headers, json={"back": "кошка"}).json()["revision"] == 4
    assert client.delete(f"{PATH}/{set_id}/cards/{dog}", headers=headers).status_code == 204
    renamed = client.patch(f"{PATH}/{set_id}", headers=headers, json={"title": "Pets"})
    assert (renamed.json()["title"], renamed.json()["revision"]) == ("Pets", 5)
    assigned = _assign(client, headers, set_id, student, student)
    assert assigned.json()["student_ids"] == [str(student)]
    listed = client.get(PATH)
    assert listed.json() == {"sets": [assigned.json()]}
    assert listed.headers["cache-control"] == "no-store"

    _sign_in(client, test_engine, student)
    seen = client.get(LEARNING)
    assert seen.headers["cache-control"] == "no-store"
    cards = [{"id": cat, "front": "cat", "back": "кошка"}]
    assert seen.json() == {"sets": [{"id": set_id, "title": "Pets", "revision": 5, "cards": cards}]}
    _sign_in(client, test_engine, other)
    assert client.get(LEARNING).json() == {"sets": []}

    role = text("UPDATE users SET role = :role WHERE id = :id")
    _sign_in(client, test_engine, student)
    with test_engine.begin() as connection:
        connection.execute(role, {"id": teacher_id, "role": "student"})
    assert client.get(LEARNING).json() == {"sets": []}
    with test_engine.begin() as connection:
        connection.execute(role, {"id": teacher_id, "role": "teacher"})

    headers = _sign_in(client, test_engine, teacher_id)
    path = f"/api/v1/account/teacher/students/{student}"
    assert client.delete(path, headers=headers).status_code == 204
    assert client.get(PATH).json()["sets"][0]["student_ids"] == []
    assert client.delete(f"{PATH}/{set_id}", headers=headers).status_code == 204
    assert _count(test_engine, "cards") == _count(test_engine, "card_set_students") == 0


def test_foreign_sets_cards_and_students_are_not_found(
    client: TestClient, test_engine: Engine
) -> None:
    other_id, other = _teacher(client, test_engine)
    stranger = _user(test_engine)
    _link(test_engine, other_id, stranger)
    foreign = _set(client, other)
    foreign_card = _add(client, other, foreign).json()["cards"][0]["id"]
    _, headers = _teacher(client, test_engine)
    mine = _set(client, headers)

    assert [row["id"] for row in client.get(PATH).json()["sets"]] == [mine]
    for target in (foreign, str(uuid4())):
        for response in _mutations(client, headers, target, foreign_card):
            assert (response.status_code, response.json()["code"]) == (404, "card_set_not_found")
    # A card of another set under a set of one's own.
    card = f"{PATH}/{mine}/cards/{foreign_card}"
    for response in (
        client.patch(card, headers=headers, json={"back": "Х"}),
        client.delete(card, headers=headers),
    ):
        assert (response.status_code, response.json()["code"]) == (404, "card_not_found")
    for student in (stranger, uuid4()):
        response = _assign(client, headers, mine, student)
        assert (response.status_code, response.json()["code"]) == (404, "student_not_found")
    assert _count(test_engine, "cards") == 1
    assert _count(test_engine, "card_set_students") == 0


@pytest.mark.parametrize("case", ["anonymous", "revoked", "origin", "csrf"])
def test_requests_that_must_not_pass(client: TestClient, test_engine: Engine, case: str) -> None:
    teacher_id, headers = _teacher(client, test_engine)
    set_id = _set(client, headers)
    card_id = _add(client, headers, set_id).json()["cards"][0]["id"]
    if case == "anonymous":
        client.cookies.clear()
    elif case == "revoked":
        with test_engine.begin() as connection:
            connection.execute(
                text("UPDATE users SET role = 'student' WHERE id = :id"), {"id": teacher_id}
            )
    else:
        name = "Origin" if case == "origin" else "X-CSRF-Token"
        headers = headers | {name: "wrong"}

    responses = _mutations(client, headers, set_id, card_id)
    responses.append(client.post(PATH, headers=headers, json={"title": "T"}))
    if case in {"anonymous", "revoked"}:
        responses.append(client.get(PATH))
    if case == "anonymous":
        responses.append(client.get(LEARNING))

    for response in responses:
        assert response.status_code == (401 if case == "anonymous" else 403)
    assert (_count(test_engine, "card_sets"), _count(test_engine, "cards")) == (1, 1)


def test_bad_text_and_duplicate_fronts_are_refused(client: TestClient, test_engine: Engine) -> None:
    _, headers = _teacher(client, test_engine)
    set_id, second_set = _set(client, headers), _set(client, headers)
    _add(client, headers, set_id, "Cat")
    dog = _add(client, headers, set_id, "dog").json()["cards"][1]["id"]
    card = f"{PATH}/{set_id}/cards/{dog}"

    for response in (
        _add(client, headers, set_id, "cAT"),
        client.patch(card, headers=headers, json={"front": "CAT"}),
    ):
        assert (response.status_code, response.json()["code"]) == (409, "card_exists")
    assert _add(client, headers, second_set, "cat").status_code == 201
    assert client.get(PATH).json()["sets"][0]["revision"] == 3

    bad = [{"front": " "}, {"front": "a\nb"}, {"back": "x" * 201}, {"back": None}, {"extra": "1"}]
    for change in bad:
        for response in (
            client.post(f"{PATH}/{set_id}/cards", headers=headers, json=CARD | change),
            client.patch(card, headers=headers, json=change),
        ):
            assert response.status_code == 422
    assert client.patch(card, headers=headers, json={}).status_code == 422
    for title in (" ", "x" * 81, "a\tb"):
        assert client.post(PATH, headers=headers, json={"title": title}).status_code == 422
    huge = client.post(PATH, headers=headers, json={"title": "x" * 17000})
    assert huge.status_code == 413


def test_texts_that_look_alike_are_one_card(client: TestClient, test_engine: Engine) -> None:
    _, headers = _teacher(client, test_engine)
    set_id = _set(client, headers)
    assert _add(client, headers, set_id, "caf\u00e9 au lait").status_code == 201

    for front in ("cafe\u0301 au lait", "caf\u00e9  au\u00a0lait"):
        response = _add(client, headers, set_id, front)
        assert (response.status_code, response.json()["code"]) == (409, "card_exists")
    for front in ("\u200b", "\u202e", "\u2063 \u200b"):
        assert _add(client, headers, set_id, front).status_code == 422
    assert _add(client, headers, set_id, "\U0001f468\u200d\U0001f4bb").status_code == 201


def test_the_limits_hold_under_parallel_requests(client: TestClient, test_engine: Engine) -> None:
    teacher_id, headers = _teacher(client, test_engine)
    set_id = _set(client, headers)
    with test_engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO card_sets SELECT gen_random_uuid(), :teacher, 'T', 1, now() "
                "FROM generate_series(1, 99)"
            ),
            {"teacher": teacher_id},
        )
        connection.execute(
            text(
                "INSERT INTO cards SELECT gen_random_uuid(), :set, n::text, 'b', n "
                "FROM generate_series(1, 199) AS n"
            ),
            {"set": set_id},
        )
    full = client.post(PATH, headers=headers, json={"title": "T"})
    assert (full.status_code, full.json()["code"]) == (409, "card_sets_limit_reached")
    ready = Barrier(2)

    def meet(*_args: object) -> None:
        # Both requests meet after the count unless the second one is held back.
        if _args[2].startswith("INSERT INTO cards "):
            try:
                ready.wait(timeout=1)
            except BrokenBarrierError:
                pass

    event.listen(Engine, "before_cursor_execute", meet)
    try:
        with ThreadPoolExecutor(max_workers=2) as executor:
            futures = [executor.submit(_add, client, headers, set_id, f) for f in ("a", "b")]
            responses = [future.result(timeout=20) for future in futures]
    finally:
        event.remove(Engine, "before_cursor_execute", meet)

    assert sorted(response.status_code for response in responses) == [201, 409]
    assert "cards_limit_reached" in "".join(response.text for response in responses)
    assert _count(test_engine, "cards") == 200


def test_migration_adds_and_drops_the_tables(scratch: Engine) -> None:  # noqa: F811
    query = (
        "SELECT count(to_regclass(t)) FROM unnest(ARRAY['card_sets','cards','card_set_students']) t"
    )
    _migrate("head")
    assert _rows(scratch, query) == [(3,)]
    _migrate("0013_links", down=True)
    assert _rows(scratch, query) == [(0,)]
    _migrate("head")
    assert _rows(scratch, query) == [(3,)]
