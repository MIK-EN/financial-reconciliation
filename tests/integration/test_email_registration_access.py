"""What confirm does with the guest's result, request checks, races and logs."""

import logging
from datetime import timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, text
from sqlalchemy.orm import Session

from english_for_developers.storage.models import OnboardingRun, User
from tests.integration import email_auth as auth
from tests.integration import test_email_registration_limits as limits
from tests.integration import test_registration as registration

onboarding_client = registration.registration_client
EMAIL = "reader@example.test"


@pytest.fixture(autouse=True)
def email_auth(monkeypatch: pytest.MonkeyPatch) -> None:
    auth.enable(monkeypatch)


def test_a_result_finished_after_start_can_still_be_claimed(
    onboarding_client: object, test_engine: Engine
) -> None:
    client, headers = auth.browser()
    auth.start(client, headers, EMAIL)
    _, run = registration._complete(client, headers)
    created = auth.confirm(client, headers, auth.code_for(test_engine, EMAIL))
    assert created.status_code == 201 and created.json()["current_run_id"] is None

    claimed = client.post(
        f"/api/v1/onboarding/{run['id']}/claim",
        headers={**headers, "X-CSRF-Token": created.json()["csrf_token"]},
        json={"expected_revision": run["revision"]},
    )

    assert claimed.status_code == 200 and claimed.json()["saved_to_account"]


@pytest.mark.parametrize(
    "spoil",
    [
        "expires_at = now() - interval '1 minute'",
        "status = 'active', recommended_level = NULL, selected_level = NULL, "
        "reason_code = NULL, completed_at = NULL",
    ],
    ids=["expired", "unfinished"],
)
def test_an_unusable_result_is_not_attached(
    onboarding_client: object, test_engine: Engine, spoil: str
) -> None:
    client, headers = auth.browser()
    _, run = registration._complete(client, headers)
    auth.start(client, headers, EMAIL, run_id=run["id"])
    with test_engine.begin() as connection:
        connection.execute(text(f"UPDATE onboarding_runs SET {spoil}"))
    created = auth.confirm(client, headers, auth.code_for(test_engine, EMAIL))
    assert created.status_code == 201 and created.json()["current_run_id"] is None
    with Session(test_engine) as db:
        assert db.get(OnboardingRun, UUID(run["id"])).user_id is None


@pytest.mark.parametrize("route", ["resend", "confirm"])
@pytest.mark.parametrize(
    ("change", "code"),
    [
        ({"Origin": "https://evil.test"}, "origin_not_allowed"),
        ({"X-CSRF-Token": "wrong"}, "csrf_not_allowed"),
    ],
)
def test_later_steps_check_origin_and_csrf(
    test_engine: Engine, route: str, change: dict[str, str], code: str
) -> None:
    client, headers = auth.browser()
    auth.start(client, headers, EMAIL)
    auth.pass_time(test_engine, timedelta(seconds=60))
    body = {"code": auth.code_for(test_engine, EMAIL)} if route == "confirm" else {}
    response = client.post(f"{auth.BASE}/{route}", headers=headers | change, json=body)
    assert (response.status_code, response.json()["code"]) == (403, code)
    assert auth.count(test_engine, "users") == 0
    assert len(auth.letters(test_engine, EMAIL)) == 1


def test_parallel_starts_of_one_browser_keep_one_registration(test_engine: Engine) -> None:
    client, headers = auth.browser()
    tabs = [limits._copy(client) for _ in range(4)]
    responses = limits._parallel([lambda t=t: auth.start(t, headers, EMAIL) for t in tabs])
    assert sorted(r.status_code for r in responses) == [202, 429, 429, 429]
    assert auth.count(test_engine, "pending_registrations") == 1


def test_no_letter_follows_once_the_address_is_confirmed_elsewhere(test_engine: Engine) -> None:
    client, headers = auth.browser()
    auth.start(client, headers, EMAIL)
    with Session(test_engine) as db, db.begin():
        now = db.execute(text("SELECT now()")).scalar_one()
        db.add(User(id=uuid4(), email=EMAIL, email_verified_at=now, created_at=now))
    auth.pass_time(test_engine, timedelta(seconds=60))
    assert auth.resend(client, headers).status_code == 202
    assert [row.status for row in auth.letters(test_engine, EMAIL)] == ["cancelled"]


def test_logs_carry_no_address_code_or_password(
    test_engine: Engine, caplog: pytest.LogCaptureFixture
) -> None:
    client, headers = auth.browser()
    with caplog.at_level(logging.DEBUG):
        auth.start(client, headers, EMAIL)
        code = auth.code_for(test_engine, EMAIL)
        auth.confirm(client, headers, auth.wrong(code))
        auth.confirm(client, headers, code)
    messages = "\n".join(
        record.getMessage()
        for record in caplog.records
        if record.name.startswith("english_for_developers")
    )
    assert EMAIL not in messages and auth.PASSWORD not in messages
    assert code not in messages and auth.wrong(code) not in messages
