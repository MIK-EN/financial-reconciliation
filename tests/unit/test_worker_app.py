"""Delivery settings of the worker and its healthcheck file."""

from pathlib import Path

import pytest

from english_for_developers.jobs import app as jobs_app


def test_a_task_ends_before_the_broker_would_deliver_it_again() -> None:
    conf = jobs_app.make_app("redis://127.0.0.1:1/0").conf

    assert conf.task_acks_late and conf.task_reject_on_worker_lost
    assert conf.worker_prefetch_multiplier == 1 and conf.task_ignore_result
    assert conf.task_soft_time_limit < conf.task_time_limit
    assert conf.task_time_limit < conf.broker_transport_options["visibility_timeout"]


def test_the_heartbeat_is_not_touched_while_the_broker_is_away(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    heartbeat = tmp_path / "worker.heartbeat"
    monkeypatch.setattr(jobs_app, "HEARTBEAT", heartbeat)

    jobs_app.beat("redis://127.0.0.1:1/0")

    assert not heartbeat.exists()
