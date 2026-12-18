"""Unauthenticated readiness probe: the API answers and the database is reachable."""

from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from english_for_developers.api.dependencies import get_db
from english_for_developers.api.errors import ApiError

router = APIRouter(prefix="/api/v1")


@router.get("/health")
def get_health(session: Session = Depends(get_db)) -> dict[str, str]:  # noqa: B008
    try:
        session.execute(text("SELECT 1"))
    except SQLAlchemyError as exc:
        raise ApiError(503, "unavailable", "Service is unavailable") from exc
    return {"status": "ok"}
