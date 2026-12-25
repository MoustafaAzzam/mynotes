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
        await storage.delete_object("note-attachments", "u1/f1/a b#c.pdf")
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
        await storage.delete_object("note-attachments", "u1/f1/x")  # no error: it's gone


@pytest.mark.parametrize(
    ("response", "code"),
    [
        (
            httpx.Response(400, json={"statusCode": "404", "code": "NoSuchBucket"}),
            "STORAGE_NO_BUCKET",
        ),
        (httpx.Response(403, json={"message": "nope"}), "STORAGE_AUTH"),
        (  # the real local Storage answer to a bad key (US4 review round 6)
            httpx.Response(
                400,
                json={
                    "statusCode": "403",
                    "error": "Unauthorized",
                    "message": "Invalid Compact JWS",
                    "code": "AccessDenied",
                },
            ),
            "STORAGE_AUTH",
        ),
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
        await storage.delete_object("note-attachments", "u1/f1/x")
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
    "first",
    [httpx.ReadTimeout("answer lost"), httpx.ConnectError("refused"), httpx.Response(503)],
)
async def test_missing_after_a_retry_is_done(first: Exception | httpx.Response) -> None:
    """Whether the first attempt deleted it or it was already missing, it is gone: done. Which
    of the two is not reported, since it can't be known (US4 review, rounds 1 to 4)."""
    answers: list[Exception | httpx.Response] = [first, httpx.Response(400, json=MISSING)]

    def handler(_: httpx.Request) -> httpx.Response:
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    async with _client(httpx.MockTransport(handler)) as storage:
        await storage.delete_object("note-attachments", "u1/f1/x")
    assert answers == []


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


async def test_a_signed_url_keeps_a_base_path_intact() -> None:
    """US4 review round 4: httpx adds a slash to a base URL with a path; no `//` in the link."""
    response = httpx.Response(200, json={"signedURL": "/object/sign/b/u1/x?token=t"})

    async def no_sleep(_: float) -> None:
        return None

    async with StorageClient.for_user(
        "http://host/supabase/",
        "pk",
        "jwt",
        transport=httpx.MockTransport(lambda _: response),
        sleep=no_sleep,
    ) as storage:
        url = await storage.create_signed_url("b", "u1/x", 60)
    assert url == "http://host/supabase/storage/v1/object/sign/b/u1/x?token=t"


# --- uploads (US5) ------------------------------------------------------------------------------


def _user_client(handler: httpx.MockTransport) -> StorageClient:
    return StorageClient.for_user(BASE, "sb_publishable_test", "user.jwt", transport=handler)


async def test_upload_acts_as_the_user_and_never_overwrites() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"Key": "note-attachments/u/a/x.png"})

    async with _user_client(httpx.MockTransport(handler)) as storage:
        await storage.upload_object("note-attachments", "u/a/x.png", b"bytes", "image/png")
    (req,) = seen
    assert req.method == "POST"
    assert req.url.raw_path == b"/storage/v1/object/note-attachments/u/a/x.png"
    assert req.headers["authorization"] == "Bearer user.jwt"
    assert req.headers["apikey"] == "sb_publishable_test"
    assert req.headers["content-type"] == "image/png"
    assert req.headers["x-upsert"] == "false"
    assert req.content == b"bytes"


@pytest.mark.parametrize(
    ("response", "code"),
    [
        (
            httpx.Response(400, json={"statusCode": "413", "error": "Payload too large"}),
            "STORAGE_TOO_LARGE",
        ),
        (
            httpx.Response(400, json={"statusCode": "415", "code": "InvalidMimeType"}),
            "STORAGE_TYPE",
        ),
        (httpx.Response(400, json={"statusCode": "409", "code": "Duplicate"}), "STORAGE_DUPLICATE"),
        (httpx.Response(400, json={"statusCode": "403", "code": "AccessDenied"}), "STORAGE_AUTH"),
        (
            httpx.Response(400, json={"statusCode": "404", "code": "NoSuchBucket"}),
            "STORAGE_NO_BUCKET",
        ),
        (httpx.Response(429), "STORAGE_RATE_LIMITED"),
        (httpx.Response(502), "STORAGE_5XX"),
        (httpx.Response(400, json={"statusCode": "400"}), "STORAGE_4XX"),
    ],
)
async def test_upload_failures_have_stable_codes(response: httpx.Response, code: str) -> None:
    async with _user_client(httpx.MockTransport(lambda _r: response)) as storage:
        with pytest.raises(StorageError) as caught:
            await storage.upload_object("note-attachments", "u/a/x.png", b"b", "image/png")
    assert caught.value.code == code


async def test_upload_is_sent_once_even_on_a_5xx() -> None:
    """Not idempotent: a lost answer may mean the object exists (see `upload_object`)."""
    calls = 0

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(503)

    async with _user_client(httpx.MockTransport(handler)) as storage:
        with pytest.raises(StorageError):
            await storage.upload_object("note-attachments", "u/a/x.png", b"b", "image/png")
    assert calls == 1


async def test_signed_url_can_name_the_download() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"signedURL": "/object/sign/b/u/a/x.pdf?token=t"})

    async with _user_client(httpx.MockTransport(handler)) as storage:
        url = await storage.create_signed_url("b", "u/a/x.pdf", 60, download_as="تقرير 1.pdf")
    assert url.startswith(f"{BASE}/storage/v1/object/sign/b/u/a/x.pdf?token=t&download=")
    assert " " not in url and "تقرير" not in url  # percent-encoded


async def test_signing_reads_a_rate_limit_from_the_body() -> None:
    """US5 review round 2: like uploads, a 4xx whose body says 429 is a rate limit."""
    response = httpx.Response(400, json={"statusCode": "429", "error": "too many"})
    async with _user_client(httpx.MockTransport(lambda _r: response)) as storage:
        with pytest.raises(StorageError) as caught:
            await storage.create_signed_url("b", "u/a/x.pdf", 60)
    assert caught.value.code == "STORAGE_RATE_LIMITED"


# --- listing and bulk delete (account deletion, US6) -------------------------------------------


async def test_list_objects_walks_folders_and_pages() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        import json

        body = json.loads(request.content)
        prefix, offset = body["prefix"], body["offset"]
        if prefix == "u1/":
            return httpx.Response(
                200, json=[{"name": "f1", "id": None}, {"name": "f2", "id": None}]
            )
        if prefix == "u1/f1/":
            return httpx.Response(200, json=[{"name": "a.png", "id": "1"}])
        if prefix == "u1/f2/" and offset == 0:
            return httpx.Response(200, json=[{"name": f"p{i}", "id": str(i)} for i in range(1000)])
        return httpx.Response(200, json=[{"name": "last", "id": "x"}])

    async with _client(httpx.MockTransport(handler)) as storage:
        found = await storage.list_objects("profile-avatars", "u1/")
    assert len(found) == 1002
    assert "u1/f1/a.png" in found and "u1/f2/p999" in found and "u1/f2/last" in found


@pytest.mark.parametrize(
    ("response", "code"),
    [
        (httpx.Response(404, text="Not Found"), "STORAGE_UNEXPECTED_404"),
        (
            httpx.Response(400, json={"statusCode": "429", "error": "slow down"}),
            "STORAGE_RATE_LIMITED",
        ),
        (
            httpx.Response(400, json={"statusCode": "404", "code": "NoSuchBucket"}),
            "STORAGE_NO_BUCKET",
        ),
        (httpx.Response(400, json={"statusCode": "403", "code": "AccessDenied"}), "STORAGE_AUTH"),
        (httpx.Response(400, json={"statusCode": "400", "error": "bad"}), "STORAGE_4XX"),
    ],
    ids=["bare-404", "rate-limited-400", "no-bucket", "auth", "other"],
)
async def test_list_and_bulk_delete_failures_have_specific_codes(
    response: httpx.Response, code: str
) -> None:
    async with _client(httpx.MockTransport(lambda _req: response)) as storage:
        with pytest.raises(StorageError) as listed:
            await storage.list_objects("profile-avatars", "u1/")
        with pytest.raises(StorageError) as deleted:
            await storage.delete_objects("profile-avatars", ["u1/f1/a.png"])
    assert listed.value.code == code
    assert deleted.value.code == code
