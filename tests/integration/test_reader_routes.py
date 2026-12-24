import json
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from decimal import Decimal
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from english_for_developers.api.dependencies import get_now
from english_for_developers.reader import fetch, words
from english_for_developers.reader.text import TRUNCATE_BYTES
from english_for_developers.storage.models import (
    DictionaryEntry,
    User,
    UserWord,
    WordOccurrence,
)
from tests.integration import test_registration as registration

reader_client = registration.registration_client

# Taken from the real clock: the session cookie expires `session_ttl_days` after
# NOW, and the test client drops a cookie that has already expired.
NOW = datetime.now(UTC).replace(hour=12, minute=0, second=0, microsecond=0)
BASE = "/api/v1/reader"
ARTICLE = "# Deploy guide\n\nWe deploy the branch daily.\n\nCall `connect()` before retrying."


@pytest.fixture
def client(reader_client: TestClient) -> TestClient:
    reader_client.app.dependency_overrides[get_now] = lambda: NOW
    return reader_client


@pytest.fixture
def auth(client: TestClient) -> dict[str, str]:
    headers, run = registration._complete(client)
    body = registration._register(client, headers, run).json()
    return {"Origin": "http://testserver", "X-CSRF-Token": body["csrf_token"]}


def _other_user(test_engine: Engine) -> UUID:
    with Session(test_engine) as db:
        user = User(id=uuid4(), username=None, password_hash=None, created_at=NOW)
        db.add(user)
        db.commit()
        return user.id


def _save_document(client, auth, text=ARTICLE):
    response = client.post(f"{BASE}/documents", headers=auth, json={"text": text})
    assert response.status_code == 200, response.text
    return response.json()


def test_extract_is_open_to_guests_and_keeps_code(client) -> None:
    response = client.post(f"{BASE}/extract", json={"kind": "paste", "text": ARTICLE})
    assert response.status_code == 200
    body = response.json()
    assert body["title"] == "Deploy guide"
    assert body["truncated"] is False
    assert len(body["text_sha256"]) == 64
    paragraphs = body["paragraphs"]
    assert "".join(token["t"] for token in paragraphs[1]) == "We deploy the branch daily."
    assert {"t": "deploy", "lemma": "deploy"} in paragraphs[1]
    assert {"t": "Deploy", "lemma": "deploy"} in paragraphs[0]
    assert "".join(token["t"] for token in paragraphs[2]) == "Call `connect()` before retrying."
    assert {"t": "`connect()`", "lemma": None, "kind": "code"} in paragraphs[2]


def test_extract_returns_the_tokenized_text_and_it_saves_as_the_same_article(client, auth) -> None:
    # An indented fence and uneven blank lines: gluing tokens back together would lose them.
    text = "Intro\n\n\n    ```\n\tcode\n\nmore\n```\nAfter the branch.\n"
    extracted = client.post(f"{BASE}/extract", json={"kind": "paste", "text": text}).json()
    assert extracted["text"] == text
    saved = client.post(
        f"{BASE}/documents",
        headers=auth,
        json={"title": extracted["title"], "text": extracted["text"]},
    ).json()
    assert saved["text_sha256"] == extracted["text_sha256"]
    document = client.get(f"{BASE}/documents/{saved['id']}", headers=auth).json()
    assert document["paragraphs"] == extracted["paragraphs"]


@pytest.mark.parametrize(
    ("text", "truncated"),
    [
        ('ab "q"\n' * 26_000, True),  # over the cut: shortened
        ('"\n' * (TRUNCATE_BYTES // 2), False),  # worst case: every byte doubles in JSON
    ],
)
def test_an_extracted_article_saves_without_413(client, auth, text, truncated) -> None:
    extracted = client.post(f"{BASE}/extract", json={"kind": "paste", "text": text}).json()
    assert extracted["truncated"] is truncated
    assert len(extracted["text"].encode()) <= TRUNCATE_BYTES
    body = json.dumps(
        {
            "title": "t" * 300,
            "text": extracted["text"],
            "source_url": "https://e.test/" + "a" * 2000,
        }
    ).encode()
    assert len(body) <= 256 * 1024
    response = client.post(
        f"{BASE}/documents", content=body, headers={**auth, "Content-Type": "application/json"}
    )
    assert response.status_code == 200
    assert response.json()["text_sha256"] == extracted["text_sha256"]


def test_extract_rejects_empty_text(client) -> None:
    empty = client.post(f"{BASE}/extract", json={"kind": "paste", "text": "  \n "})
    assert empty.status_code == 422
    assert empty.json()["code"] == "empty_text"


def _body_of_size(size: int) -> bytes:
    overhead = len(json.dumps({"kind": "paste", "text": ""}).encode())
    return json.dumps({"kind": "paste", "text": "a" * (size - overhead)}).encode()


def test_body_limits_are_route_specific(client, auth) -> None:
    json_type = {"Content-Type": "application/json"}
    at_limit = _body_of_size(256 * 1024)
    assert len(at_limit) == 256 * 1024
    assert client.post(f"{BASE}/extract", content=at_limit, headers=json_type).status_code == 200
    over = _body_of_size(256 * 1024 + 1)
    assert client.post(f"{BASE}/extract", content=over, headers=json_type).status_code == 413
    docs = client.post(f"{BASE}/documents", content=over, headers={**auth, **json_type})
    assert docs.status_code == 413
    small_over = json.dumps({"translation": "я" * 8000}).encode()
    assert len(small_over) > 16 * 1024
    word = client.put(f"{BASE}/words/deploy", content=small_over, headers={**auth, **json_type})
    assert word.status_code == 413
    assert word.json()["code"] == "request_too_large"


def test_dictionary_lookup_is_public(client, test_engine) -> None:
    with Session(test_engine) as db:
        db.add_all(
            DictionaryEntry(lemma="branch", rank=rank, translation=text, source="glossary")
            for rank, text in enumerate(["ветка", "ответвление", "филиал"], start=1)
        )
        db.commit()
    body = client.get(f"{BASE}/dictionary/Branch").json()
    assert body["lemma"] == "branch"
    assert [m["translation"] for m in body["meanings"]] == ["ветка", "ответвление", "филиал"]
    assert client.get(f"{BASE}/dictionary/zzzz").json()["meanings"] == []
    assert client.get(f"{BASE}/dictionary/bad word").status_code == 422
    assert client.get(f"{BASE}/dictionary/{'a' * 65}").status_code == 422


def test_guest_gets_401_and_unsafe_requests_need_origin(client, auth) -> None:
    client.cookies.clear()
    assert client.get(f"{BASE}/words").status_code == 401
    assert client.get(f"{BASE}/lemmas").status_code == 401
    assert client.get(f"{BASE}/documents").status_code == 401
    guest = client.post(
        f"{BASE}/documents", headers={"Origin": "http://testserver"}, json={"text": ARTICLE}
    )
    assert guest.status_code == 401
    bad_origin = client.post(
        f"{BASE}/documents", headers={**auth, "Origin": "http://evil.example"}, json={"text": "x"}
    )
    assert bad_origin.status_code == 403


def test_document_lifecycle_and_words_survive_deletion(client, auth, test_engine) -> None:
    document = _save_document(client, auth)
    assert document["title"] == "Deploy guide"
    assert document["word_count"] == 10
    assert _save_document(client, auth)["id"] == document["id"]
    assert [d["id"] for d in client.get(f"{BASE}/documents").json()] == [document["id"]]

    opened = client.get(f"{BASE}/documents/{document['id']}").json()
    assert len(opened["paragraphs"]) == 3

    patched = client.patch(
        f"{BASE}/documents/{document['id']}", headers=auth, json={"last_paragraph": 2}
    )
    assert patched.json()["last_paragraph"] == 2
    assert client.get(f"{BASE}/documents/{document['id']}").json()["last_paragraph"] == 2

    saved = client.put(
        f"{BASE}/words/deploy",
        headers=auth,
        json={"translation": "развернуть", "document_id": document["id"], "sentence": "We deploy."},
    )
    assert saved.status_code == 200

    assert client.delete(f"{BASE}/documents/{document['id']}", headers=auth).status_code == 204
    assert client.get(f"{BASE}/documents/{document['id']}").status_code == 404
    kept = client.get(f"{BASE}/words").json()
    assert [w["lemma"] for w in kept] == ["deploy"]
    assert kept[0]["document_id"] is None
    assert kept[0]["sentence"] == "We deploy."


def test_document_limit_returns_409(client, auth, monkeypatch) -> None:
    monkeypatch.setattr(words, "MAX_DOCUMENTS", 2)
    _save_document(client, auth, "First text.")
    _save_document(client, auth, "Second text.")
    third = client.post(f"{BASE}/documents", headers=auth, json={"text": "Third text."})
    assert third.status_code == 409
    assert third.json()["code"] == "document_limit"
    assert _save_document(client, auth, "First text.")["title"] == "First text."


def test_document_rejects_non_http_source_url(client, auth) -> None:
    response = client.post(
        f"{BASE}/documents",
        headers=auth,
        json={"text": "Hello world.", "source_url": "javascript:alert(1)"},
    )
    assert response.status_code == 422


def test_word_save_edit_filter_and_lemmas(client, auth) -> None:
    document = _save_document(client, auth)
    other = _save_document(client, auth, "Another text.")
    body = {"translation": "развернуть", "document_id": document["id"], "sentence": "We deploy."}
    first = client.put(f"{BASE}/words/Deploy", headers=auth, json=body).json()
    again = client.put(
        f"{BASE}/words/deploy", headers=auth, json={**body, "translation": "выкатить"}
    ).json()
    assert again["id"] == first["id"]
    assert again["translation"] == "выкатить"
    client.put(
        f"{BASE}/words/text",
        headers=auth,
        json={"translation": "текст", "document_id": other["id"], "sentence": "Another text."},
    )
    assert client.get(f"{BASE}/lemmas").json() == {"lemmas": ["deploy", "text"]}
    in_document = client.get(f"{BASE}/words", params={"document_id": document["id"]}).json()
    assert [w["lemma"] for w in in_document] == ["deploy"]
    assert in_document[0]["document_title"] == "Deploy guide"

    edited = client.patch(f"{BASE}/words/{first['id']}", headers=auth, json={"translation": "ок"})
    assert edited.json()["translation"] == "ок"
    assert client.delete(f"{BASE}/words/{first['id']}", headers=auth).status_code == 204
    assert client.get(f"{BASE}/lemmas").json() == {"lemmas": ["text"]}


def test_concurrent_save_creates_one_word_and_one_occurrence(client, auth, test_engine) -> None:
    document = _save_document(client, auth)
    body = {"translation": "развернуть", "document_id": document["id"], "sentence": "We deploy."}
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(
            pool.map(
                lambda _: client.put(f"{BASE}/words/deploy", headers=auth, json=body).status_code,
                range(4),
            )
        )
    assert results == [200] * 4
    with Session(test_engine) as db:
        assert db.scalar(select(func.count()).select_from(UserWord)) == 1
        assert db.scalar(select(func.count()).select_from(WordOccurrence)) == 1


def test_review_schedules_and_rejects_stale_or_invalid(client, auth) -> None:
    word = client.put(
        f"{BASE}/words/deploy", headers=auth, json={"translation": "развернуть"}
    ).json()
    due = client.get(f"{BASE}/words", params={"due": "today"}).json()
    assert [w["lemma"] for w in due] == ["deploy"]

    url = f"{BASE}/words/{word['id']}/review"
    reviewed = client.post(url, headers=auth, json={"rating": 3, "expected_review_count": 0})
    assert reviewed.status_code == 200
    assert reviewed.json()["review_count"] == 1
    assert reviewed.json()["interval_days"] == 3
    stale = client.post(url, headers=auth, json={"rating": 3, "expected_review_count": 0})
    assert stale.status_code == 409
    assert stale.json()["code"] == "stale_review"
    assert client.get(f"{BASE}/words", params={"due": "today"}).json() == []
    bad = client.post(url, headers=auth, json={"rating": 5, "expected_review_count": 1})
    assert bad.status_code == 422


def test_words_preview_the_next_intervals_of_schedule(client, auth, test_engine) -> None:
    """GET /words and the review answer carry what `schedule()` gives for each rating, per word."""
    new = client.put(f"{BASE}/words/deploy", headers=auth, json={"translation": "a"}).json()
    old = client.put(f"{BASE}/words/branch", headers=auth, json={"translation": "b"}).json()
    with Session(test_engine) as db:
        row = db.get(UserWord, UUID(old["id"]))
        assert row is not None
        row.ease, row.interval_days, row.repetitions = Decimal("2.10"), 10, 2
        db.commit()
    listed = {w["lemma"]: w for w in client.get(f"{BASE}/words").json()}
    assert listed["deploy"]["next_intervals"] == {
        "1": {"minutes": 1},
        "2": {"days": 1},
        "3": {"days": 3},
        "4": {"days": 6},
    }
    for lemma, card in (
        ("deploy", words.Card(Decimal("2.50"), 0, 0)),
        ("branch", words.Card(Decimal("2.10"), 10, 2)),
    ):
        for rating in words.Rating:
            expected = words.schedule(card, rating, NOW)[0].interval_days
            got = listed[lemma]["next_intervals"][str(int(rating))]
            assert got == ({"minutes": 1} if rating is words.Rating.AGAIN else {"days": expected})
    # 10 days at ease 2.10: hard 12, good 21, easy 27 (not the first-review constants).
    assert listed["branch"]["next_intervals"]["3"] == {"days": 21}
    reviewed = client.post(
        f"{BASE}/words/{new['id']}/review",
        headers=auth,
        json={"rating": 3, "expected_review_count": 0},
    ).json()
    assert reviewed["next_intervals"]["3"] == {"days": 8}  # 3 days x ease 2.5 = 7.5, half up


def test_foreign_resources_are_404(client, auth, test_engine) -> None:
    stranger = _other_user(test_engine)
    with Session(test_engine) as db:
        document = words.save_document(
            db, stranger, title="T", text="Secret.", source_url=None, word_count=1, now=NOW
        )
        word = words.save_word(
            db,
            stranger,
            lemma="secret",
            translation="секрет",
            sentence="Secret.",
            document_id=document.id,
            now=NOW,
        )
        db.commit()
        document_id, word_id = str(document.id), str(word.id)

    assert client.get(f"{BASE}/documents/{document_id}").status_code == 404
    assert (
        client.patch(
            f"{BASE}/documents/{document_id}", headers=auth, json={"last_paragraph": 1}
        ).status_code
        == 404
    )
    assert client.delete(f"{BASE}/documents/{document_id}", headers=auth).status_code == 404
    review = client.post(
        f"{BASE}/words/{word_id}/review",
        headers=auth,
        json={"rating": 3, "expected_review_count": 0},
    )
    assert review.status_code == 404
    assert (
        client.patch(f"{BASE}/words/{word_id}", headers=auth, json={"translation": "x"}).status_code
        == 404
    )
    assert client.delete(f"{BASE}/words/{word_id}", headers=auth).status_code == 404
    attach = client.put(
        f"{BASE}/words/leak",
        headers=auth,
        json={"translation": "x", "document_id": document_id, "sentence": "s"},
    )
    assert attach.status_code == 404
    assert client.get(f"{BASE}/words").json() == []
    assert UUID(document_id)


def test_concurrent_review_applies_once(client, auth, test_engine) -> None:
    word = client.put(
        f"{BASE}/words/deploy", headers=auth, json={"translation": "развернуть"}
    ).json()
    url = f"{BASE}/words/{word['id']}/review"
    with ThreadPoolExecutor(max_workers=4) as pool:
        codes = sorted(
            pool.map(
                lambda _: (
                    client.post(
                        url, headers=auth, json={"rating": 3, "expected_review_count": 0}
                    ).status_code
                ),
                range(4),
            )
        )
    assert codes == [200, 409, 409, 409]
    with Session(test_engine) as db:
        assert db.scalar(select(UserWord.review_count)) == 1


def test_concurrent_document_save_creates_one_row(client, auth) -> None:
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(
            pool.map(
                lambda _: client.post(
                    f"{BASE}/documents", headers=auth, json={"text": ARTICLE}
                ).json()["id"],
                range(4),
            )
        )
    assert len(set(results)) == 1
    assert len(client.get(f"{BASE}/documents").json()) == 1


def test_documents_accept_body_exactly_at_limit(client, auth) -> None:
    overhead = len(json.dumps({"text": ""}).encode())
    body = json.dumps({"text": "a" * (256 * 1024 - overhead)}).encode()
    assert len(body) == 256 * 1024
    response = client.post(
        f"{BASE}/documents",
        content=body,
        headers={**auth, "Content-Type": "application/json"},
    )
    assert response.status_code == 200


def test_other_mutations_keep_the_16k_limit(client, auth) -> None:
    json_type = {**auth, "Content-Type": "application/json"}
    big = json.dumps({"translation": "я" * 8000}).encode()
    assert len(big) > 16 * 1024
    assert (
        client.patch(f"{BASE}/words/{uuid4()}", content=big, headers=json_type).status_code == 413
    )
    position = json.dumps({"last_paragraph": 1, "pad": "x" * 17000}).encode()
    assert (
        client.patch(f"{BASE}/documents/{uuid4()}", content=position, headers=json_type).status_code
        == 413
    )
    review = json.dumps({"rating": 3, "expected_review_count": 0, "pad": "x" * 17000}).encode()
    assert (
        client.post(f"{BASE}/words/{uuid4()}/review", content=review, headers=json_type).status_code
        == 413
    )


def test_reader_responses_are_no_store_except_dictionary(client, auth) -> None:
    for path in ("/words", "/lemmas", "/documents"):
        assert client.get(f"{BASE}{path}").headers["cache-control"] == "no-store"
    assert (
        client.post(f"{BASE}/extract", json={"kind": "paste", "text": "Hi there."}).headers[
            "cache-control"
        ]
        == "no-store"
    )
    assert "cache-control" not in client.get(f"{BASE}/dictionary/branch").headers


def test_list_returns_latest_occurrence_per_word(client, auth) -> None:
    first = _save_document(client, auth, "First text.")
    second = _save_document(client, auth, "Second text.")
    for hour, (document, sentence) in enumerate(
        ((first, "Old sentence."), (second, "New sentence.")), start=1
    ):
        client.app.dependency_overrides[get_now] = lambda hour=hour: NOW.replace(hour=12 + hour)
        client.put(
            f"{BASE}/words/text",
            headers=auth,
            json={"translation": "текст", "document_id": document["id"], "sentence": sentence},
        )
    (only,) = client.get(f"{BASE}/words").json()
    assert only["sentence"] == "New sentence."
    (scoped,) = client.get(f"{BASE}/words", params={"document_id": first["id"]}).json()
    assert scoped["sentence"] == "Old sentence."


# --- T9: import by URL (DNS and network are mocked) ---


def _mock_site(monkeypatch, handler, ip="93.184.216.34"):
    import httpx

    monkeypatch.setattr(fetch, "_resolve", lambda host: [ip])
    monkeypatch.setattr(fetch, "_transport", lambda: httpx.MockTransport(handler))


def _page(request):
    import httpx

    return httpx.Response(200, headers={"Content-Type": "text/html"}, content=_URL_PAGE)


_URL_PAGE = (
    "<html><head><title>Deploy guide | Blog</title></head><body><article><h1>Deploy guide</h1>"
    + "".join(
        f"<p>Paragraph {i}: we deploy the branch daily and check the logs after every release "
        "so that the team can fix problems quickly.</p>"
        for i in range(8)
    )
    + "</article></body></html>"
).encode()


def test_extract_url_returns_tokens_like_paste(client, monkeypatch) -> None:
    _mock_site(monkeypatch, _page)
    response = client.post(
        f"{BASE}/extract", json={"kind": "url", "url": "https://example.com/post"}
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["source_url"] == "https://example.com/post"
    assert "Deploy guide" in body["title"]
    pasted = client.post(
        f"{BASE}/extract", json={"kind": "paste", "text": "we deploy the branch daily"}
    ).json()
    deploy = [t for p in body["paragraphs"] for t in p if t["t"] == "deploy"]
    assert deploy and deploy[0] == {"t": "deploy", "lemma": "deploy"}
    assert pasted["paragraphs"][0][0].keys() == deploy[0].keys()


def test_extract_url_title_from_request_wins(client, monkeypatch) -> None:
    _mock_site(monkeypatch, _page)
    response = client.post(
        f"{BASE}/extract",
        json={"kind": "url", "url": "https://example.com/post", "title": "My title"},
    )
    assert response.json()["title"] == "My title"


def test_extract_url_without_url_is_422(client) -> None:
    response = client.post(f"{BASE}/extract", json={"kind": "url"})
    assert response.status_code == 422
    assert response.json()["code"] == "empty_url"


def test_extract_url_private_address_is_422_without_ip_in_message(client, monkeypatch) -> None:
    _mock_site(monkeypatch, _page, ip="10.1.2.3")
    response = client.post(f"{BASE}/extract", json={"kind": "url", "url": "http://example.com/"})
    assert response.status_code == 422
    assert response.json()["code"] == "invalid_url"
    assert "10.1.2.3" not in response.text


def test_extract_url_third_parallel_import_is_503(client, monkeypatch) -> None:
    _mock_site(monkeypatch, _page)
    assert fetch._SLOTS.acquire(blocking=False)
    assert fetch._SLOTS.acquire(blocking=False)
    try:
        response = client.post(
            f"{BASE}/extract", json={"kind": "url", "url": "https://example.com/post"}
        )
    finally:
        fetch._SLOTS.release()
        fetch._SLOTS.release()
    assert response.status_code == 503
    assert response.json()["code"] == "import_busy"
    assert response.json()["message"] == "Попробуйте через минуту или вставьте текст"


def test_extract_url_does_not_open_a_database_session(client, monkeypatch) -> None:
    from english_for_developers.api.dependencies import get_db

    def forbidden():
        raise AssertionError("url import must not use the database")
        yield

    client.app.dependency_overrides[get_db] = forbidden
    _mock_site(monkeypatch, _page)
    try:
        response = client.post(
            f"{BASE}/extract", json={"kind": "url", "url": "https://example.com/post"}
        )
    finally:
        del client.app.dependency_overrides[get_db]
    assert response.status_code == 200
