import pytest
from sqlalchemy.exc import OperationalError
from sqlalchemy.exc import TimeoutError as PoolTimeoutError

from english_for_developers.api.dependencies import get_db


class RecordingSession:
    def __init__(self, error: Exception | None = None) -> None:
        self.error = error
        self.statements: list[str] = []

    def execute(self, statement):
        self.statements.append(str(statement))
        if self.error is not None:
            raise self.error
        return None


def test_health_checks_database_and_returns_ok(app, client) -> None:
    session = RecordingSession()
    app.dependency_overrides[get_db] = lambda: session

    response = client.get("/api/v1/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
    assert session.statements == ["SELECT 1"]


@pytest.mark.parametrize(
    "error",
    [
        OperationalError("SELECT 1", {}, Exception("password=secret host=db")),
        PoolTimeoutError("QueuePool limit reached, password=secret"),
    ],
)
def test_health_returns_503_when_database_fails(app, client, error) -> None:
    app.dependency_overrides[get_db] = lambda: RecordingSession(error)

    response = client.get("/api/v1/health")

    assert response.status_code == 503
    body = response.json()
    assert body["code"] == "unavailable"
    assert "secret" not in response.text
    assert "request_id" in body
