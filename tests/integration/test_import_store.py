"""Transitions of an import job."""

from redis import Redis

from english_for_developers.jobs import store

ARTICLE = store.Article("Title", "Text", "https://example.test/", True)


def test_a_new_job_is_queued_and_expires(test_redis: Redis) -> None:
    store.create(test_redis, "a")

    assert store.read(test_redis, "a") == store.Job("queued")
    assert store.TTL_SECONDS - 10 <= test_redis.ttl("import:job:a") <= store.TTL_SECONDS
    assert store.read(test_redis, "unknown") is None


def test_a_final_status_never_changes_and_cannot_start_again(test_redis: Redis) -> None:
    store.create(test_redis, "a")
    assert store.start(test_redis, "a")
    assert store.read(test_redis, "a") == store.Job("running")
    store.finish(test_redis, "a", ARTICLE)

    store.fail(test_redis, "a", "fetch_failed")

    assert not store.start(test_redis, "a")
    assert store.read(test_redis, "a") == store.Job("done", article=ARTICLE)


def test_a_failed_job_keeps_its_first_code(test_redis: Redis) -> None:
    store.create(test_redis, "a")
    store.fail(test_redis, "a", "not_html")

    store.finish(test_redis, "a", ARTICLE)

    assert store.read(test_redis, "a") == store.Job("failed", code="not_html")


def test_the_third_start_fails_the_job(test_redis: Redis) -> None:
    store.create(test_redis, "a")

    assert [store.start(test_redis, "a") for _ in range(3)] == [True, True, False]
    assert store.read(test_redis, "a") == store.Job("failed", code="import_failed")


def test_an_expired_job_is_not_created_again(test_redis: Redis) -> None:
    assert not store.start(test_redis, "gone")
    store.finish(test_redis, "gone", ARTICLE)
    store.fail(test_redis, "gone", "not_html")

    assert test_redis.keys("*") == []


def test_a_job_waiting_too_long_reads_as_failed(test_redis: Redis) -> None:
    store.create(test_redis, "a")
    test_redis.hincrbyfloat("import:job:a", "created", -(store.STALE_SECONDS - 5))
    assert store.read(test_redis, "a") == store.Job("queued")

    test_redis.hincrbyfloat("import:job:a", "created", -10)

    assert store.read(test_redis, "a") == store.Job("failed", code="import_failed")


def test_a_job_reported_as_failed_cannot_start_or_succeed_later(test_redis: Redis) -> None:
    for job_id in ("waiting", "running"):
        store.create(test_redis, job_id)
    assert store.start(test_redis, "running")
    for job_id in ("waiting", "running"):
        test_redis.hincrbyfloat(f"import:job:{job_id}", "created", -(store.STALE_SECONDS + 1))

    assert not store.start(test_redis, "waiting")
    store.finish(test_redis, "running", ARTICLE)

    for job_id in ("waiting", "running"):
        assert test_redis.hget(f"import:job:{job_id}", "status") == b"failed"
