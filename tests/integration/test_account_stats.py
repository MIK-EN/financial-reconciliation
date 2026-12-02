import json
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from english_for_developers.accounts.activity import record_event
from english_for_developers.api.dependencies import get_now
from english_for_developers.storage.models import ActivityEvent, BrowserSession, User
from english_for_developers.trainer.content import TrainerContent
from english_for_developers.trainer.importer import import_trainer
from tests.integration import test_registration as registration

account_client = registration.registration_client


def account(client):
    headers, run = registration._complete(client)
    result = registration._register(client, headers, run)
    assert result.status_code == 201
    return result.json()


def trainer(test_engine):
    raw = json.loads(Path("content/trainer-v1.json").read_text())
    with Session(test_engine) as db:
        import_trainer(db, TrainerContent.model_validate(raw), activate=True)
        db.commit()
    exercise = raw["topics"][0]["exercises"][0]
    return raw, exercise


def test_stats_registration_and_utc_aggregation(account_client, test_engine):
    user = account(account_client)
    now = datetime(2026, 12, 2, 0, 30, tzinfo=UTC)
    with Session(test_engine) as db:
        events = db.scalars(select(ActivityEvent)).all()
        assert sorted(e.kind for e in events) == ["login", "onboarding", "onboarding"]
        for event in events:
            event.created_at = now - timedelta(days=1)
        uid = UUID(user["user_id"])
        record_event(db, uid, "login", uuid4(), now)
        record_event(db, uid, "login", uuid4(), now - timedelta(days=2))
        # Same instant belongs to Dec 1 in UTC, though its local date is Dec 2.
        record_event(db, uid, "login", uuid4(), datetime.fromisoformat("2026-12-02T01:00:00+03:00"))
        record_event(db, uid, "login", uuid4(), now - timedelta(days=200))
        other = User(id=uuid4(), username=None, password_hash=None, created_at=now)
        db.add(other)
        db.flush()
        record_event(db, other.id, "login", uuid4(), now)
        db.commit()
    account_client.app.dependency_overrides[get_now] = lambda: now
    response = account_client.get("/api/v1/account/stats")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    result = response.json()
    assert result["timezone"] == "UTC"
    assert result["selected_level"] == "foundations"
    assert result["trainer_solved"] == result["trainer_correct"] == 0
    assert result["active_days"] == 4
    assert result["current_streak"] == 3
    assert len(result["days"]) == 182
    assert result["days"][-1] == {"date": "2026-12-02", "count": 1}
    assert result["days"][-2] == {"date": "2026-12-01", "count": 4}


def test_empty_account_and_expired_access(account_client, test_engine):
    user = account(account_client)
    with Session(test_engine) as db:
        db.query(ActivityEvent).delete()
        db.get(User, UUID(user["user_id"])).current_run_id = None
        db.commit()
    result = account_client.get("/api/v1/account/stats").json()
    assert result["active_days"] == result["current_streak"] == 0
    assert result["selected_level"] is None
    assert all(d["count"] == 0 for d in result["days"])
    with Session(test_engine) as db:
        for auth in db.scalars(
            select(BrowserSession).where(BrowserSession.kind == "authenticated")
        ):
            auth.expires_at = datetime.now(UTC) - timedelta(seconds=1)
        db.commit()
    assert account_client.get("/api/v1/account/stats").status_code == 401
    account_client.cookies.clear()
    response = account_client.get("/api/v1/account/stats")
    assert response.status_code == 401
    assert response.headers["cache-control"] == "no-store"


def test_trainer_retries_latest_answer_and_security(account_client, test_engine):
    user = account(account_client)
    raw, exercise = trainer(test_engine)
    headers = {"Origin": "http://testserver", "X-CSRF-Token": user["csrf_token"]}
    wrong = next(o["id"] for o in exercise["options"] if o["id"] != exercise["correct_option_id"])
    body = dict(
        attempt_id=str(uuid4()),
        content_version=raw["version"],
        exercise_id=exercise["id"],
        option_id=wrong,
    )

    def post(body=body, headers=headers):
        return account_client.post("/api/v1/account/trainer/answers", json=body, headers=headers)

    assert post(headers={**headers, "Origin": "https://foreign.example"}).status_code == 403
    assert post(headers={**headers, "X-CSRF-Token": "wrong"}).status_code == 403
    assert post(body={**body, "option_id": "unknown"}).status_code == 422
    assert post(body={**body, "user_id": user["user_id"]}).status_code == 422
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert list(pool.map(lambda _: post().status_code, range(2))) == [204, 204]
    assert post().status_code == 204
    assert post(body={**body, "option_id": exercise["correct_option_id"]}).status_code == 409
    stats = account_client.get("/api/v1/account/stats").json()
    assert stats["trainer_solved"] == 1 and stats["trainer_correct"] == 0
    assert (
        post(
            body={**body, "attempt_id": str(uuid4()), "option_id": exercise["correct_option_id"]}
        ).status_code
        == 204
    )
    stats = account_client.get("/api/v1/account/stats").json()
    assert stats["trainer_solved"] == stats["trainer_correct"] == 1
    progress = account_client.get(
        "/api/v1/account/trainer", params={"content_version": raw["version"]}
    )
    assert progress.json() == {exercise["id"]: exercise["correct_option_id"]}
    with Session(test_engine) as db:
        assert (
            db.scalar(
                select(func.count())
                .select_from(ActivityEvent)
                .where(ActivityEvent.kind == "trainer")
            )
            == 2
        )
    account_client.cookies.clear()
    assert post().status_code == 401


def test_activity_rollback_does_not_leave_event(account_client, test_engine):
    user = account(account_client)
    with Session(test_engine) as db:
        before = db.scalar(select(func.count()).select_from(ActivityEvent))
        with pytest.raises(RuntimeError):
            with db.begin_nested():
                record_event(db, UUID(user["user_id"]), "login", uuid4(), datetime.now(UTC))
                assert db.scalar(select(func.count()).select_from(ActivityEvent)) == before + 1
                raise RuntimeError("rollback")
        assert db.scalar(select(func.count()).select_from(ActivityEvent)) == before


def test_logged_in_onboarding_claim_retry_and_login_events(account_client, test_engine):
    user = account(account_client)
    _, run = registration._complete(account_client)
    headers = {"Origin": "http://testserver", "X-CSRF-Token": user["csrf_token"]}
    for _ in range(2):
        response = account_client.post(
            f"/api/v1/onboarding/{run['id']}/claim",
            headers=headers,
            json={"expected_revision": run["revision"]},
        )
        assert response.status_code == 200
    with Session(test_engine) as db:
        assert (
            db.scalar(
                select(func.count())
                .select_from(ActivityEvent)
                .where(ActivityEvent.kind == "onboarding")
            )
            == 4
        )
    assert account_client.post("/api/v1/auth/logout", headers=headers, json={}).status_code == 204
    guest = account_client.post(
        "/api/v1/browser-session", headers={"Origin": "http://testserver"}, json={}
    ).json()
    headers["X-CSRF-Token"] = guest["csrf_token"]
    response = account_client.post(
        "/api/v1/auth/login",
        headers=headers,
        json={"username": user["username"], "password": registration.PASSWORD},
    )
    assert response.status_code == 200
    with Session(test_engine) as db:
        assert (
            db.scalar(
                select(func.count()).select_from(ActivityEvent).where(ActivityEvent.kind == "login")
            )
            == 2
        )
