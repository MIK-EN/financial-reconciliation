from datetime import date, timedelta

import pytest

from english_for_developers.accounts.activity import current_streak

TODAY = date(2026, 12, 2)


@pytest.mark.parametrize(
    "offsets,expected",
    [
        ([], 0),
        ([0], 1),
        ([1], 1),
        ([2], 0),
        ([0, 1, 2, 4], 3),
        ([1, 2, 3], 3),
        ([0, 2], 1),
        ([-1], 0),
    ],
)
def test_current_streak(offsets, expected):
    assert current_streak({TODAY - timedelta(days=n) for n in offsets}, TODAY) == expected
