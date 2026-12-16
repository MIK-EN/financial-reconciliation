from collections.abc import Iterator
from unittest.mock import patch

import pytest

from english_for_developers.api import dependencies
from english_for_developers.settings import Settings


@pytest.fixture(autouse=True)
def clean_factory_cache() -> Iterator[None]:
    dependencies._session_factory.cache_clear()
    yield
    dependencies._session_factory.cache_clear()


def test_get_db_reuses_session_factory_per_database_url() -> None:
    settings = Settings(database_url="postgresql+psycopg://u:p@localhost/db")
    with patch.object(dependencies, "make_session_factory") as make:
        for _ in range(2):
            gen = dependencies.get_db(settings)
            next(gen)
            gen.close()
    assert make.call_count == 1
