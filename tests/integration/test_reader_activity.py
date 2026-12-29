"""Сохранение слова и оценка карточки попадают в активность кабинета."""

import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from uuid import UUID, uuid5

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session

from english_for_developers.api.dependencies import get_now
from english_for_developers.reader import words
from english_for_developers.storage.models import ActivityEvent
from tests.integration import test_registration as registration
from tests.integration.test_email_schema import _migrate, _rows
from tests.integration.test_email_schema import scratch as scratch  # fixture

BASE = "/api/v1/reader"
# From the real clock: the test client drops an already expired session cookie.
NOW = datetime.now(UTC).replace(hour=12, minute=0, second=0, microsecond=0)
KINDS = ["word_saved", "word_reviewed"]

reader_client = registration.registration_client


@pytest.fixture
def auth(reader_client: TestClient) -> dict[str, str]:
    reader_client.app.dependency_overrides[get_now] = lambda: NOW
    headers, run = registration._complete(reader_client)
    body = registration._register(reader_client, headers, run).json()
    return {"Origin": "http://testserver", "X-CSRF-Token": body["csrf_token"]}


def _events(engine: Engine) -> list[tuple[str, UUID, datetime]]:
    with Session(engine) as db:
        rows = db.scalars(select(ActivityEvent).where(ActivityEvent.kind.in_(KINDS))).all()
        return sorted((e.kind, e.source_id, e.created_at) for e in rows)


def _save(client: TestClient, auth: dict[str, str], translation: str = "a") -> str:
    result = client.put(f"{BASE}/words/deploy", headers=auth, json={"translation": translation})
    assert result.status_code == 200
    return result.json()["id"]


def _review(client: TestClient, auth: dict[str, str], word_id: str, expected: int) -> int:
    body = {"rating": 3, "expected_review_count": expected}
    return client.post(f"{BASE}/words/{word_id}/review", headers=auth, json=body).status_code


def test_saving_a_word_counts_once(reader_client, auth, test_engine) -> None:
    word_id = _save(reader_client, auth)
    assert _save(reader_client, auth, "b") == word_id
    assert _events(test_engine) == [("word_saved", UUID(word_id), NOW)]


def test_each_review_counts_once_and_a_stale_one_does_not(reader_client, auth, test_engine) -> None:
    word_id = _save(reader_client, auth)
    assert _review(reader_client, auth, word_id, 0) == 200
    assert _review(reader_client, auth, word_id, 0) == 409
    assert [kind for kind, _, _ in _events(test_engine)] == ["word_reviewed", "word_saved"]
    assert _review(reader_client, auth, word_id, 1) == 200
    reviews = {source for kind, source, _ in _events(test_engine) if kind == "word_reviewed"}
    assert reviews == {uuid5(UUID(word_id), "0"), uuid5(UUID(word_id), "1")}


def test_review_and_resave_of_one_word_do_not_deadlock(reader_client, auth, monkeypatch) -> None:
    word_id = _save(reader_client, auth)
    reviewing = threading.Event()
    record = words.record_event

    def slow_record(db, user_id, kind, source_id, now) -> None:
        if kind == "word_reviewed":
            reviewing.set()
            time.sleep(0.5)  # the other request takes its locks meanwhile
        record(db, user_id, kind, source_id, now)

    monkeypatch.setattr(words, "record_event", slow_record)
    with ThreadPoolExecutor(max_workers=2) as pool:
        review = pool.submit(_review, reader_client, auth, word_id, 0)
        assert reviewing.wait(timeout=5)
        save = pool.submit(_save, reader_client, auth, "b")
        assert review.result(timeout=10) == 200
        assert save.result(timeout=10) == word_id


def test_word_events_colour_today_but_are_not_trainer_answers(reader_client, auth) -> None:
    before = reader_client.get("/api/v1/account/stats").json()
    word_id = _save(reader_client, auth)
    assert _review(reader_client, auth, word_id, 0) == 200
    after = reader_client.get("/api/v1/account/stats").json()
    assert after["days"][-1]["date"] == NOW.date().isoformat()
    assert after["days"][-1]["count"] == before["days"][-1]["count"] + 2
    assert (after["trainer_solved"], after["trainer_correct"]) == (0, 0)


def test_migration_downgrade_drops_only_word_events(scratch: Engine) -> None:
    insert = (
        "INSERT INTO activity_events (id, user_id, kind, source_id, created_at) "
        "SELECT gen_random_uuid(), id, :kind, gen_random_uuid(), now() FROM users"
    )
    _migrate("head")
    with scratch.begin() as connection:
        connection.execute(
            text("INSERT INTO users (id, created_at) VALUES (gen_random_uuid(), now())")
        )
        for kind in ["login", *KINDS]:
            connection.execute(text(insert), {"kind": kind})
    _migrate("0009_email_auth", down=True)
    assert _rows(scratch, "SELECT kind FROM activity_events") == [("login",)]
    _migrate("head")
