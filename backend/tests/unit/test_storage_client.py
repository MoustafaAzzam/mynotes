"""T103 — the Storage client's answers, retries and error codes (research R19).

Real HTTP shapes from local Supabase Storage: a missing object is HTTP 400 with
`{"statusCode": "404", "code": "NoSuchKey"}`; a missing bucket uses `NoSuchBucket`.
"""

from __future__ import annotations

import httpx
import pytest

from app.integrations.supabase.storage import MAX_ATTEMPTS, StorageClient, StorageError

BASE = "http://storage.test"


def _client(handler: httpx.MockTransport) -> StorageClient:
    async def no_sleep(_: float) -> None:
        return None

    return StorageClient.for_service(BASE, "sb_secret_test", transport=handler, sleep=no_sleep)


async def test_delete_sends_the_secret_key_and_the_exact_encoded_path() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"message": "Successfully deleted"})

    async with _client(httpx.MockTransport(handler)) as storage:
        assert await storage.delete_object("note-attachments", "u1/f1/a b#c.pdf") is True
    (req,) = seen
    assert req.method == "DELETE"
    assert req.url.raw_path == b"/storage/v1/object/note-attachments/u1/f1/a%20b%23c.pdf"
    assert req.headers["apikey"] == "sb_secret_test"
    assert req.headers["authorization"] == "Bearer sb_secret_test"


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(404, json={"statusCode": "404", "code": "NoSuchKey"}),
        httpx.Response(400, json={"statusCode": "404", "error": "not_found"}),  # older Storage
        httpx.Response(
            400,
            json={
                "statusCode": "404",
                "error": "not_found",
                "message": "Object not found",
                "code": "NoSuchKey",
            },
        ),
    ],
)
async def test_an_object_already_gone_is_not_an_error(response: httpx.Response) -> None:
    async with _client(httpx.MockTransport(lambda _: response)) as storage:
        assert await storage.delete_object("note-attachments", "u1/f1/x") is False


@pytest.mark.parametrize(
    ("response", "code"),
    [
        (
            httpx.Response(400, json={"statusCode": "404", "code": "NoSuchBucket"}),
            "STORAGE_NO_BUCKET",
        ),
        (httpx.Response(403, json={"message": "nope"}), "STORAGE_AUTH"),
        (httpx.Response(400, json={"message": "bad"}), "STORAGE_4XX"),
    ],
)
async def test_other_client_errors_are_coded_and_not_retried(
    response: httpx.Response, code: str
) -> None:
    calls = 0

    def handler(_: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return response

    async with _client(httpx.MockTransport(handler)) as storage:
        with pytest.raises(StorageError) as caught:
            await storage.delete_object("note-attachments", "u1/f1/x")
    assert caught.value.code == code
    assert calls == 1


async def test_5xx_is_retried_then_succeeds() -> None:
    answers = [httpx.Response(503), httpx.Response(502), httpx.Response(200, json={})]

    async with _client(httpx.MockTransport(lambda _: answers.pop(0))) as storage:
        assert await storage.delete_object("note-attachments", "u1/f1/x") is True
    assert answers == []


@pytest.mark.parametrize(
    ("failure", "code"),
    [
        (httpx.ReadTimeout("slow"), "STORAGE_TIMEOUT"),
        (httpx.ConnectError("refused"), "STORAGE_NETWORK"),
        (httpx.Response(500, text="internal detail"), "STORAGE_5XX"),
        (httpx.Response(429), "STORAGE_RATE_LIMITED"),
    ],
)
async def test_retries_are_bounded_and_end_in_a_code(
    failure: Exception | httpx.Response, code: str
) -> None:
    calls = 0

    def handler(_: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if isinstance(failure, Exception):
            raise failure
        return failure

    async with _client(httpx.MockTransport(handler)) as storage:
        with pytest.raises(StorageError) as caught:
            await storage.delete_object("note-attachments", "u1/f1/x")
    assert caught.value.code == code
    assert "internal detail" not in str(caught.value)  # upstream text never travels on
    assert calls == MAX_ATTEMPTS


async def test_user_calls_carry_the_users_token_not_the_key() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"signedURL": "/object/sign/b/u1/x?token=t"})

    storage = StorageClient.for_user(
        BASE, "sb_publishable_x", "user.jwt", transport=httpx.MockTransport(handler)
    )
    async with storage:
        url = await storage.create_signed_url("b", "u1/x", 60)
    assert url == f"{BASE}/storage/v1/object/sign/b/u1/x?token=t"
    assert seen[0].headers["apikey"] == "sb_publishable_x"
    assert seen[0].headers["authorization"] == "Bearer user.jwt"


async def test_missing_after_a_retry_counts_as_deleted() -> None:
    """US4 review: the first attempt deleted it but its answer was lost; the audit must not say
    "already gone"."""
    answers = [httpx.Response(503), httpx.Response(400, json={"code": "NoSuchKey"})]

    async with _client(httpx.MockTransport(lambda _: answers.pop(0))) as storage:
        assert await storage.delete_object("note-attachments", "u1/f1/x") is True


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(404),
        httpx.Response(404, text="<html>Not Found</html>"),
        httpx.Response(404, json={"message": "route not found"}),
    ],
)
async def test_a_404_that_isnt_storages_own_answer_is_an_error(response: httpx.Response) -> None:
    """US4 review round 2: a wrong base URL or proxy must not mark jobs done."""
    async with _client(httpx.MockTransport(lambda _: response)) as storage:
        with pytest.raises(StorageError) as caught:
            await storage.delete_object("note-attachments", "u1/f1/x")
    assert caught.value.code == "STORAGE_UNEXPECTED_404"


MISSING = {"statusCode": "404", "code": "NoSuchKey"}


@pytest.mark.parametrize(
    ("first", "deleted"),
    [
        (httpx.ReadTimeout("answer lost"), True),
        (httpx.RemoteProtocolError("connection dropped"), True),
        (httpx.Response(503), True),
        (httpx.ConnectError("refused"), False),
        (httpx.ConnectTimeout("no route"), False),
        (httpx.Response(429), False),
    ],
)
async def test_missing_after_a_retry_is_deleted_only_if_the_first_attempt_could_have_run(
    first: Exception | httpx.Response, deleted: bool
) -> None:
    """US4 review round 2: a 429 or refused connection never reached Storage."""
    answers: list[Exception | httpx.Response] = [first, httpx.Response(400, json=MISSING)]

    def handler(_: httpx.Request) -> httpx.Response:
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    async with _client(httpx.MockTransport(handler)) as storage:
        assert await storage.delete_object("note-attachments", "u1/f1/x") is deleted


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(200, text="<html>proxy page</html>"),
        httpx.Response(200, json=["not", "an", "object"]),
        httpx.Response(200, json={"signedURL": 42}),
    ],
)
async def test_an_odd_signed_url_answer_is_a_storage_error(response: httpx.Response) -> None:
    async with _client(httpx.MockTransport(lambda _: response)) as storage:
        with pytest.raises(StorageError) as caught:
            await storage.create_signed_url("note-attachments", "u1/f1/x", 60)
    assert caught.value.code == "STORAGE_BAD_RESPONSE"
