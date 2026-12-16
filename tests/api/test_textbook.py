from collections.abc import Iterator
from datetime import datetime
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from english_for_developers.accounts.sessions import hash_session_token
from english_for_developers.api.dependencies import get_db, get_now, get_settings
from english_for_developers.app import create_app
from english_for_developers.settings import Settings
from english_for_developers.storage.models import (
    Base,
    BrowserSession,
    TextbookProgress,
    TextbookRelease,
    User,
)
from english_for_developers.textbook.catalog import lessons
from english_for_developers.textbook.study import COURSE_TIMEZONE, grade


def test_textbook_starts_with_unit_one_and_teacher_releases_one_student() -> None:
    engine = create_engine(
        "sqlite+pysqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(
        engine,
        tables=[
            User.__table__,
            BrowserSession.__table__,
            TextbookRelease.__table__,
            TextbookProgress.__table__,
        ],
    )
    factory = sessionmaker(engine, expire_on_commit=False)
    # SQLite drops timezone information; production PostgreSQL preserves it.
    now = datetime(2026, 12, 11, 12)
    teacher_id, student_id, other_id = uuid4(), uuid4(), uuid4()
    with factory.begin() as db:
        for user_id in (teacher_id, student_id, other_id):
            db.add(
                User(
                    id=user_id,
                    username=None,
                    password_hash=None,
                    current_run_id=None,
                    created_at=now,
                )
            )
        for user_id, token in (
            (teacher_id, "teacher-token"),
            (student_id, "student-token"),
            (other_id, "other-token"),
        ):
            db.add(
                BrowserSession(
                    id=uuid4(),
                    kind="authenticated",
                    token_hash=hash_session_token(token),
                    user_id=user_id,
                    csrf_secret="csrf-secret",
                    created_at=now,
                    expires_at=datetime(2026, 12, 20),
                )
            )

    app = create_app()
    settings = Settings(teacher_user_id=str(teacher_id))

    def db_dependency() -> Iterator[Session]:
        with factory() as db:
            yield db

    app.dependency_overrides[get_db] = db_dependency
    app.dependency_overrides[get_now] = lambda: now
    app.dependency_overrides[get_settings] = lambda: settings

    with TestClient(app, base_url="http://testserver") as client:
        client.cookies.set("eds_auth_dev", "student-token")
        initial = client.get("/api/v1/textbook")
        assert initial.status_code == 200
        assert [unit["number"] for unit in initial.json()["units"] if unit["released"]] == [1]
        assert len(initial.json()["queue"]) == 106
        card = initial.json()["queue"][0]
        no_csrf = client.post(
            "/api/v1/textbook/grades",
            json={"card_id": card["id"], "expected_seen_count": 0, "known": True},
            headers={"Origin": "http://testserver"},
        )
        assert no_csrf.status_code == 403
        graded = client.post(
            "/api/v1/textbook/grades",
            json={"card_id": card["id"], "expected_seen_count": 0, "known": True},
            headers={"Origin": "http://testserver", "X-CSRF-Token": "csrf-secret"},
        )
        assert graded.status_code == 200
        assert len(graded.json()["queue"]) == 105
        stale = client.post(
            "/api/v1/textbook/grades",
            json={"card_id": card["id"], "expected_seen_count": 0, "known": True},
            headers={"Origin": "http://testserver", "X-CSRF-Token": "csrf-secret"},
        )
        assert stale.json()["applied"] is False
        assert client.get("/api/v1/textbook/students").status_code == 403
        client.cookies.set("eds_auth_dev", "teacher-token")
        released = client.post(
            "/api/v1/textbook/students/release-next",
            json={"student_id": str(student_id), "expected_current_unit": 1},
            headers={"Origin": "http://testserver", "X-CSRF-Token": "csrf-secret"},
        )
        assert released.status_code == 200
        assert released.json()["released_unit"] == 2
        repeated = client.post(
            "/api/v1/textbook/students/release-next",
            json={"student_id": str(student_id), "expected_current_unit": 1},
            headers={"Origin": "http://testserver", "X-CSRF-Token": "csrf-secret"},
        )
        assert repeated.status_code == 409
        client.cookies.set("eds_auth_dev", "student-token")
        assert [
            unit["number"]
            for unit in client.get("/api/v1/textbook").json()["units"]
            if unit["released"]
        ] == [1, 2]
        client.cookies.set("eds_auth_dev", "other-token")
        assert [
            unit["number"]
            for unit in client.get("/api/v1/textbook").json()["units"]
            if unit["released"]
        ] == [1]
    with factory() as db:
        assert (
            db.scalar(select(TextbookProgress).where(TextbookProgress.user_id == student_id))
            is not None
        )
    unit_one_cards = [card for lesson in lessons() if lesson.unit == 1 for card in lesson.cards]
    with factory.begin() as db:
        for card in unit_one_cards:
            assert grade(db, other_id, card.id, 0, True, now)
        assert [
            row.unit_number
            for row in db.scalars(
                select(TextbookRelease).where(TextbookRelease.user_id == other_id)
            )
        ] == [1]
        today = now.astimezone(COURSE_TIMEZONE).date()
        for card in unit_one_cards:
            db.get(TextbookProgress, (other_id, card.id)).due_on = today
        db.flush()
        for card in unit_one_cards[:101]:
            assert grade(db, other_id, card.id, 1, True, now)
        for card in unit_one_cards[101:]:
            assert grade(db, other_id, card.id, 1, False, now)
        assert [
            row.unit_number
            for row in db.scalars(
                select(TextbookRelease).where(TextbookRelease.user_id == other_id)
            )
        ] == [1, 2]
    engine.dispose()


def test_textbook_requires_authentication() -> None:
    app = create_app()
    app.dependency_overrides[get_db] = lambda: None
    app.dependency_overrides[get_settings] = lambda: Settings(
        database_url="postgresql+psycopg://x", expected_origin="http://testserver"
    )
    with TestClient(app, base_url="http://testserver") as client:
        response = client.get("/api/v1/textbook")
        assert response.status_code == 401
        assert response.json()["code"] == "authentication_required"


@pytest.mark.parametrize(
    ("path", "body"),
    [
        ("/api/v1/textbook/grades", {"card_id": "c", "expected_seen_count": 0, "known": True}),
        (
            "/api/v1/textbook/students/release-next",
            {"student_id": str(uuid4()), "expected_current_unit": 1},
        ),
    ],
)
def test_textbook_mutations_check_origin_before_session(path: str, body: dict[str, object]) -> None:
    app = create_app()
    app.dependency_overrides[get_db] = lambda: None
    app.dependency_overrides[get_settings] = lambda: Settings(expected_origin="http://testserver")
    with TestClient(app, base_url="http://testserver") as client:
        foreign = client.post(path, json=body, headers={"Origin": "https://evil.example"})
        assert foreign.status_code == 403
        assert foreign.json()["code"] == "origin_not_allowed"
        anonymous = client.post(path, json=body, headers={"Origin": "http://testserver"})
        assert anonymous.status_code == 401
        assert anonymous.json()["code"] == "authentication_required"
