"""Email sign-up over HTTP: the whole chain, codes and attached results."""

from datetime import timedelta
from uuid import UUID

import pytest
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session

from english_for_developers.accounts import registration_confirm as service
from english_for_developers.accounts.passwords import verify_password
from english_for_developers.storage.email_models import PendingRegistration
from english_for_developers.storage.models import OnboardingRun, User
from tests.integration import email_auth as auth
from tests.integration import test_registration as registration

onboarding_client = registration.registration_client
EMAIL = "reader@example.test"


@pytest.fixture(autouse=True)
def email_auth(monkeypatch: pytest.MonkeyPatch) -> None:
    auth.enable(monkeypatch)


def test_the_account_appears_only_after_the_code(test_engine: Engine) -> None:
    client, headers = auth.browser()
    started = auth.start(client, headers, "  Reader@Example.TEST ")
    assert (started.status_code, started.json()) == (202, {"expires_in": 900, "resend_after": 60})
    assert started.headers["cache-control"] == "no-store"
    assert auth.count(test_engine, "users") == 0
    code = auth.code_for(test_engine, EMAIL)
    with Session(test_engine) as db:
        pending = db.scalars(select(PendingRegistration)).one()
        assert code not in pending.code_hmac and pending.password_hash != auth.PASSWORD
    state = client.get("/api/v1/context").json()["pending_registration"]
    assert set(state) == {"expires_at", "resend_at", "resend_after"}
    assert 0 < state["resend_after"] <= 60

    response = auth.confirm(client, headers, code)

    assert response.status_code == 201
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert (body["username"], body["current_run_id"]) == (None, None)
    context = client.get("/api/v1/context").json()
    assert context["account"]["user_id"] == body["user_id"]
    assert context["pending_registration"] is None
    with Session(test_engine) as db:
        user = db.scalars(select(User)).one()
        assert (user.email, user.username) == (EMAIL, None)
        assert user.email_verified_at is not None
        assert verify_password(auth.PASSWORD, user.password_hash)
    assert auth.count(test_engine, "pending_registrations") == 0
    assert [(row.status, row.payload) for row in auth.letters(test_engine, EMAIL)] == [
        ("cancelled", None)
    ]


def test_a_finished_result_moves_to_the_new_account(
    onboarding_client: object, test_engine: Engine
) -> None:
    client, headers = auth.browser()
    _, run = registration._complete(client, headers)
    assert auth.start(client, headers, EMAIL, run_id=run["id"]).status_code == 202
    response = auth.confirm(client, headers, auth.code_for(test_engine, EMAIL))
    assert response.status_code == 201 and response.json()["current_run_id"] == run["id"]
    with Session(test_engine) as db:
        stored = db.get(OnboardingRun, UUID(run["id"]))
        assert stored is not None and str(stored.user_id) == response.json()["user_id"]


def test_an_expired_or_foreign_run_is_skipped(
    onboarding_client: object, test_engine: Engine
) -> None:
    other, other_headers = auth.browser()
    _, foreign = registration._complete(other, other_headers)
    client, headers = auth.browser()
    assert auth.start(client, headers, EMAIL, run_id=foreign["id"]).status_code == 202
    response = auth.confirm(client, headers, auth.code_for(test_engine, EMAIL))
    assert response.status_code == 201 and response.json()["current_run_id"] is None
    with Session(test_engine) as db:
        assert db.get(OnboardingRun, UUID(foreign["id"])).user_id is None


def test_the_fifth_wrong_code_annuls_it(test_engine: Engine) -> None:
    client, headers = auth.browser()
    auth.start(client, headers, EMAIL)
    code = auth.code_for(test_engine, EMAIL)
    statuses = [auth.confirm(client, headers, auth.wrong(code)).status_code for _ in range(5)]
    assert statuses == [400, 400, 400, 400, 410]
    assert auth.confirm(client, headers, code).json()["code"] == "code_expired"
    assert auth.resend(client, headers).status_code == 410
    assert client.get("/api/v1/context").json()["pending_registration"] is None
    assert auth.count(test_engine, "users") == 0


def test_a_code_expires_and_belongs_to_one_browser(test_engine: Engine) -> None:
    client, headers = auth.browser()
    auth.start(client, headers, EMAIL)
    code = auth.code_for(test_engine, EMAIL)
    stranger, stranger_headers = auth.browser()
    assert auth.confirm(stranger, stranger_headers, code).status_code == 410
    auth.pass_time(test_engine, timedelta(minutes=15))
    assert auth.confirm(client, headers, code).json()["code"] == "code_expired"
    assert auth.resend(client, headers).status_code == 410


def test_resend_replaces_the_code_after_the_cooldown(test_engine: Engine) -> None:
    client, headers = auth.browser()
    auth.start(client, headers, EMAIL)
    first = auth.code_for(test_engine, EMAIL)
    early = auth.resend(client, headers)
    assert early.status_code == 429 and early.headers["retry-after"] in {"59", "60"}
    assert early.json()["retry_after"] == int(early.headers["retry-after"])
    assert auth.start(client, headers, EMAIL).status_code == 429
    auth.confirm(client, headers, auth.wrong(first))
    auth.pass_time(test_engine, timedelta(seconds=60))

    assert auth.resend(client, headers).status_code == 202

    old, new = auth.letters(test_engine, EMAIL)
    assert (old.status, old.payload, new.status) == ("cancelled", None, "queued")
    with Session(test_engine) as db:
        assert db.scalars(select(PendingRegistration.attempts)).one() == 0
    second = auth.code_for(test_engine, EMAIL)
    if first != second:
        assert auth.confirm(client, headers, first).status_code == 400
    assert auth.confirm(client, headers, second).status_code == 201


def test_a_new_start_replaces_the_previous_address(test_engine: Engine) -> None:
    client, headers = auth.browser()
    auth.start(client, headers, EMAIL)
    code = auth.code_for(test_engine, EMAIL)
    assert auth.start(client, headers, "second@example.test").status_code == 202
    assert auth.count(test_engine, "pending_registrations") == 1
    assert auth.letters(test_engine, EMAIL)[0].status == "cancelled"
    new = auth.code_for(test_engine, "second@example.test")
    if code != new:
        assert auth.confirm(client, headers, code).status_code == 400
    assert auth.confirm(client, headers, new).status_code == 201


def test_two_tabs_of_one_browser_share_one_registration(test_engine: Engine) -> None:
    client, headers = auth.browser()
    auth.start(client, headers, EMAIL)
    code = auth.code_for(test_engine, EMAIL)
    assert auth.confirm(client, headers, code).status_code == 201
    second_tab = auth.confirm(client, headers, code)
    assert (second_tab.status_code, second_tab.json()["code"]) == (409, "already_authenticated")
    assert auth.start(client, headers, "x@example.test").status_code == 409


@pytest.mark.parametrize(
    ("change", "status", "code"),
    [
        ({"headers": {"Origin": "https://evil.test"}}, 403, "origin_not_allowed"),
        ({"headers": {"X-CSRF-Token": "wrong"}}, 403, "csrf_not_allowed"),
        ({"email": "not-an-address"}, 422, "invalid_email"),
        ({"password": "short"}, 422, "validation_error"),
    ],
)
def test_bad_requests_create_nothing(
    test_engine: Engine, change: dict, status: int, code: str
) -> None:
    client, headers = auth.browser()
    body = {"email": EMAIL, "password": auth.PASSWORD} | {
        key: value for key, value in change.items() if key != "headers"
    }
    response = client.post(
        f"{auth.BASE}/start", headers=headers | change.get("headers", {}), json=body
    )
    assert (response.status_code, response.json()["code"]) == (status, code)
    assert auth.PASSWORD not in response.text
    assert auth.count(test_engine, "pending_registrations") == 0


def test_the_flag_stops_new_sign_ups_but_not_issued_codes(
    test_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, headers = auth.browser()
    auth.start(client, headers, EMAIL)
    code = auth.code_for(test_engine, EMAIL)
    monkeypatch.setenv("EMAIL_AUTH_ENABLED", "false")
    for response in (auth.start(client, headers, "x@example.test"), auth.resend(client, headers)):
        assert (response.status_code, response.json()["code"]) == (404, "email_auth_disabled")
    assert auth.confirm(client, headers, code).status_code == 201


def test_a_code_replaced_during_the_check_is_refused(
    test_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, headers = auth.browser()
    auth.start(client, headers, EMAIL)
    code = auth.code_for(test_engine, EMAIL)
    issue = service.issue_session_token

    def replace_then_issue() -> str:
        with test_engine.begin() as connection:
            connection.execute(text("UPDATE pending_registrations SET code_hmac = repeat('0', 64)"))
        return issue()

    # Runs after the comparison and before the transaction that creates the account.
    monkeypatch.setattr(service, "issue_session_token", replace_then_issue)
    assert auth.confirm(client, headers, code).status_code == 410
    assert auth.count(test_engine, "users") == 0
