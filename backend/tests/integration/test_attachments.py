"""T110 — attachments over HTTP against the real local Storage (FR-ATTACH-01..06; contracts
`uploadAttachment`, `discardPendingAttachment`, `getAttachmentDownloadUrl`, `saveNote`).

Uploads really reach the local `note-attachments` bucket as the signed-in user, so the bucket
policies are exercised too. Each test starts and ends with no attachments, no cleanup jobs and
no stored objects for users A and B.
"""

from __future__ import annotations

import asyncio
import contextlib
import io
import uuid
import zipfile
from collections.abc import AsyncIterator, Callable
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.db import user_transaction
from app.integrations.supabase.storage import StorageClient, StorageError
from app.jobs.service_db import create_service_engine
from app.main import create_app
from app.modules.notes import service as notes_service
from app.modules.notes.schemas import NoteSave
from tests.integration.conftest import (
    USER_A,
    USER_B,
    AuthHeaders,
    MintToken,
    _local_settings,
    claims_for,
    paragraph_doc,
    save_body,
)

pytestmark = [pytest.mark.integration, pytest.mark.usefixtures("clean_notes", "clean_storage")]

ATTACHMENTS = "/api/v1/attachments"
NOTES = "/api/v1/notes"
BUCKET = "note-attachments"
OWNER_URL = "postgresql+asyncpg://postgres:postgres@127.0.0.1:54322/postgres"

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR" + b"\x00" * 64
PDF = b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n1 0 obj\n" + b"\x00" * 32
EXE = b"MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00\xff\xff" + b"\x00" * 64
ARABIC_NAME = "تقرير الاجتماع.pdf"


# --- fixtures -----------------------------------------------------------------------------------


@pytest.fixture
async def owner() -> AsyncIterator[AsyncEngine]:
    """The database owner, to look behind RLS (rows, jobs, stored objects)."""
    eng = create_service_engine(OWNER_URL)
    yield eng
    await eng.dispose()


async def _clean(owner: AsyncEngine) -> None:
    """Remove A's and B's rows, jobs and object records. Users may not delete objects (US5
    review), and the tests hold no secret key, so the owner deletes the object rows directly
    (Storage's guard is lifted for this transaction only); local blobs left behind are
    unreachable."""
    async with owner.begin() as conn:
        await conn.execute(text("select set_config('storage.allow_delete_query', 'true', true)"))
        await conn.execute(
            text(
                "delete from storage.objects"
                " where bucket_id = :b and (storage.foldername(name))[1] in (:a, :bb)"
            ),
            {"b": BUCKET, "a": str(USER_A), "bb": str(USER_B)},
        )
        await conn.execute(
            text("delete from app.note_attachments where user_id in (:a, :b)"),
            {"a": USER_A, "b": USER_B},
        )
        await conn.execute(
            text(
                "delete from app.storage_cleanup_jobs"
                " where split_part(object_path, '/', 1) in (:a, :b)"
            ),
            {"a": str(USER_A), "b": str(USER_B)},
        )


@pytest.fixture
def local_storage(api_app: FastAPI, mint_token: MintToken) -> Callable[[uuid.UUID], StorageClient]:
    def _for(user_id: uuid.UUID) -> StorageClient:
        client: StorageClient = api_app.state.storage_for_user(mint_token(user_id))
        return client

    return _for


@pytest.fixture
async def clean_storage(owner: AsyncEngine) -> AsyncIterator[None]:
    await _clean(owner)
    yield
    await _clean(owner)


# --- helpers ------------------------------------------------------------------------------------


async def _upload(
    api: httpx.AsyncClient,
    headers: dict[str, str],
    data: bytes = PNG,
    name: str = "photo.png",
    content_type: str = "image/png",
) -> httpx.Response:
    return await api.post(ATTACHMENTS, files={"file": (name, data, content_type)}, headers=headers)


async def _staged(api: httpx.AsyncClient, headers: dict[str, str], **kw: Any) -> dict[str, Any]:
    res = await _upload(api, headers, **kw)
    assert res.status_code == 201, res.text
    body: dict[str, Any] = res.json()
    return body


async def _row(owner: AsyncEngine, attachment_id: str) -> Any:
    async with owner.connect() as conn:
        return (
            await conn.execute(
                text("select * from app.note_attachments where id = :id"), {"id": attachment_id}
            )
        ).one_or_none()


async def _object_names(owner: AsyncEngine, user_id: uuid.UUID) -> list[str]:
    async with owner.connect() as conn:
        rows = await conn.execute(
            text("select name from storage.objects where bucket_id = :b and name like :p"),
            {"b": BUCKET, "p": f"{user_id}/%"},
        )
        return [r.name for r in rows]


async def _queued(owner: AsyncEngine) -> list[str]:
    async with owner.connect() as conn:
        rows = await conn.execute(
            text(
                "select object_path from app.storage_cleanup_jobs where status = 'pending'"
                " and split_part(object_path, '/', 1) in (:a, :b)"
            ),
            {"a": str(USER_A), "b": str(USER_B)},
        )
        return [r.object_path for r in rows]


def _doc_with(attachment_id: str, kind: str = "image") -> dict[str, Any]:
    doc = paragraph_doc("See the file")
    doc["content"].append({"type": kind, "attrs": {"attachmentId": attachment_id}})
    return doc


# --- upload -------------------------------------------------------------------------------------


async def test_upload_stages_the_file_in_the_users_folder(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, owner: AsyncEngine
) -> None:
    a = auth_headers(USER_A)
    res = await _upload(api, a)
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["status"] == "staged"
    assert body["content_type"] == "image/png"
    assert body["size_bytes"] == len(PNG)
    assert body["is_image"] is True
    assert body["original_filename"] == "photo.png"

    row = await _row(owner, body["id"])
    assert row.object_path == f"{USER_A}/{body['id']}/photo.png"
    assert row.expires_at is not None
    assert await _object_names(owner, USER_A) == [row.object_path]


async def test_unicode_names_are_kept_for_display_but_not_used_as_keys(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, owner: AsyncEngine
) -> None:
    body = await _staged(
        api, auth_headers(USER_A), data=PDF, name=ARABIC_NAME, content_type="application/pdf"
    )
    assert body["original_filename"] == ARABIC_NAME
    assert body["is_image"] is False
    row = await _row(owner, body["id"])
    assert row.object_path == f"{USER_A}/{body['id']}/file.pdf"


async def test_a_renamed_executable_is_refused_and_nothing_is_stored(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, owner: AsyncEngine
) -> None:
    res = await _upload(api, auth_headers(USER_A), data=EXE, name="cat.png")
    assert res.status_code == 415, res.text
    assert res.json()["error"]["code"] == "UNSUPPORTED_MEDIA_TYPE"
    assert await _object_names(owner, USER_A) == []
    async with owner.connect() as conn:
        count = await conn.execute(
            text("select count(*) from app.note_attachments where user_id = :u"), {"u": USER_A}
        )
        assert count.scalar_one() == 0


async def test_svg_is_refused(api: httpx.AsyncClient, auth_headers: AuthHeaders) -> None:
    res = await _upload(
        api,
        auth_headers(USER_A),
        data=b"<svg onload=alert(1)/>",
        name="x.svg",
        content_type="image/svg+xml",
    )
    assert res.status_code == 415


async def test_a_file_over_the_limit_is_413(mint_token: MintToken, owner: AsyncEngine) -> None:
    app = create_app(_local_settings(attach_max_bytes=1024))
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    try:
        async with httpx.AsyncClient(transport=transport, base_url="http://api.test") as client:
            res = await client.post(
                ATTACHMENTS,
                files={"file": ("big.txt", b"x" * 1025, "text/plain")},
                headers={"Authorization": f"Bearer {mint_token(USER_A)}"},
            )
    finally:
        await app.state.jwks.aclose()
        await app.state.engine.dispose()
    assert res.status_code == 413, res.text
    assert await _object_names(owner, USER_A) == []


async def test_upload_needs_a_signed_in_user(api: httpx.AsyncClient) -> None:
    res = await api.post(ATTACHMENTS, files={"file": ("photo.png", PNG, "image/png")})
    assert res.status_code == 401


async def test_a_storage_failure_removes_the_staged_row_and_queues_its_path(
    api: httpx.AsyncClient, api_app: FastAPI, auth_headers: AuthHeaders, owner: AsyncEngine
) -> None:
    def broken(token: str) -> StorageClient:
        transport = httpx.MockTransport(lambda _req: httpx.Response(503))
        return StorageClient.for_user("http://storage.test", "pk", token, transport=transport)

    api_app.state.storage_for_user = broken
    res = await _upload(api, auth_headers(USER_A))
    assert res.status_code == 503, res.text
    async with owner.connect() as conn:
        count = await conn.execute(
            text("select count(*) from app.note_attachments where user_id = :u"), {"u": USER_A}
        )
        assert count.scalar_one() == 0
    queued = await _queued(owner)
    assert len(queued) == 1 and queued[0].startswith(f"{USER_A}/")


async def test_storage_refuses_an_upload_that_skipped_the_api(
    local_storage: Callable[[uuid.UUID], StorageClient], owner: AsyncEngine
) -> None:
    """The bucket policy needs a staged row: a direct upload with the user's own token fails."""
    path = f"{USER_A}/{uuid.uuid4()}/evil.png"
    async with local_storage(USER_A) as storage:
        with pytest.raises(StorageError):
            await storage.upload_object(BUCKET, path, PNG, "image/png")
    assert await _object_names(owner, USER_A) == []


async def test_storage_rate_limiting_is_429_not_503(
    api: httpx.AsyncClient, api_app: FastAPI, auth_headers: AuthHeaders
) -> None:
    """US5 review: Storage's 429 is passed on as 429 with Retry-After (not an outage)."""

    def busy(token: str) -> StorageClient:
        transport = httpx.MockTransport(lambda _req: httpx.Response(429))
        return StorageClient.for_user("http://storage.test", "pk", token, transport=transport)

    api_app.state.storage_for_user = busy
    res = await _upload(api, auth_headers(USER_A))
    assert res.status_code == 429, res.text
    assert int(res.headers["Retry-After"]) > 0


async def test_users_cannot_delete_their_stored_files_directly(
    api: httpx.AsyncClient,
    auth_headers: AuthHeaders,
    local_storage: Callable[[uuid.UUID], StorageClient],
    owner: AsyncEngine,
) -> None:
    """US5 review: with a delete right, a user could swap the checked file for unchecked bytes
    while its row is staged. Only the cleanup job (service key) deletes."""
    body = await _staged(api, auth_headers(USER_A))
    path = (await _row(owner, body["id"])).object_path
    async with local_storage(USER_A) as storage:
        # Refused outright, or answered as "missing" (the policy hides it): both are fine.
        with contextlib.suppress(StorageError):
            await storage.delete_object(BUCKET, path)
        with pytest.raises(StorageError):
            await storage.upload_object(BUCKET, path, b"unchecked", "image/png")
    assert await _object_names(owner, USER_A) == [path]


async def test_a_stale_save_gets_the_conflict_not_a_file_error(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    """US5 review: device B (old version, still listing a file device A removed) must be told
    about the conflict first, not asked to remove a file."""
    a = auth_headers(USER_A)
    image = await _staged(api, a)
    note = (await api.post(NOTES, json=save_body(attachment_ids=[image["id"]]), headers=a)).json()
    v1 = f'"{note["version"]}"'
    removed = await api.patch(
        f"{NOTES}/{note['id']}", json=save_body(attachment_ids=[]), headers=a | {"If-Match": v1}
    )
    assert removed.status_code == 200
    stale = await api.patch(
        f"{NOTES}/{note['id']}",
        json=save_body("Old copy", attachment_ids=[image["id"]]),
        headers=a | {"If-Match": v1},
    )
    assert stale.status_code == 409, stale.text
    assert stale.json()["error"]["code"] == "NOTE_VERSION_CONFLICT"


async def test_uploads_are_rate_limited(
    api: httpx.AsyncClient, api_app: FastAPI, auth_headers: AuthHeaders
) -> None:
    def accepting(token: str) -> StorageClient:
        transport = httpx.MockTransport(lambda _req: httpx.Response(200, json={"Key": "k"}))
        return StorageClient.for_user("http://storage.test", "pk", token, transport=transport)

    api_app.state.storage_for_user = accepting
    a = auth_headers(USER_A)
    statuses = [
        (await _upload(api, a, data=b"hi", name="a.txt", content_type="text/plain")).status_code
        for _ in range(31)
    ]
    assert statuses[:30] == [201] * 30
    assert statuses[30] == 429


# --- download -----------------------------------------------------------------------------------


async def test_download_url_serves_the_bytes_as_a_named_download(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    a = auth_headers(USER_A)
    body = await _staged(api, a, data=PDF, name=ARABIC_NAME, content_type="application/pdf")
    res = await api.get(f"{ATTACHMENTS}/{body['id']}/download", headers=a)
    assert res.status_code == 200, res.text
    signed = res.json()
    assert "download=" in signed["url"]
    async with httpx.AsyncClient() as http:
        file = await http.get(signed["url"])
    assert file.status_code == 200
    assert file.content == PDF
    assert file.headers["content-type"].startswith("application/pdf")
    assert "attachment" in file.headers.get("content-disposition", "")


async def test_inline_download_url_has_no_download_name(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    a = auth_headers(USER_A)
    body = await _staged(api, a)
    res = await api.get(f"{ATTACHMENTS}/{body['id']}/download?disposition=inline", headers=a)
    assert res.status_code == 200
    assert "download=" not in res.json()["url"]
    async with httpx.AsyncClient() as http:
        image = await http.get(res.json()["url"])
    assert image.status_code == 200 and image.content == PNG


async def test_another_user_gets_404_for_download_and_discard(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, owner: AsyncEngine
) -> None:
    body = await _staged(api, auth_headers(USER_A))
    b = auth_headers(USER_B)
    assert (await api.get(f"{ATTACHMENTS}/{body['id']}/download", headers=b)).status_code == 404
    assert (await api.delete(f"{ATTACHMENTS}/{body['id']}", headers=b)).status_code == 404
    assert (await _row(owner, body["id"])) is not None


async def test_bad_disposition_is_422(api: httpx.AsyncClient, auth_headers: AuthHeaders) -> None:
    a = auth_headers(USER_A)
    body = await _staged(api, a)
    res = await api.get(f"{ATTACHMENTS}/{body['id']}/download?disposition=evil", headers=a)
    assert res.status_code == 422


# --- discard ------------------------------------------------------------------------------------


async def test_discard_removes_a_staged_attachment_and_queues_its_file(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, owner: AsyncEngine
) -> None:
    a = auth_headers(USER_A)
    body = await _staged(api, a)
    path = (await _row(owner, body["id"])).object_path
    res = await api.delete(f"{ATTACHMENTS}/{body['id']}", headers=a)
    assert res.status_code == 204, res.text
    assert await _row(owner, body["id"]) is None
    assert await _queued(owner) == [path]
    assert (await api.delete(f"{ATTACHMENTS}/{body['id']}", headers=a)).status_code == 404


# --- note save (T118) ---------------------------------------------------------------------------


async def test_saving_a_note_attaches_and_later_detaches_its_files(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, owner: AsyncEngine
) -> None:
    a = auth_headers(USER_A)
    image = await _staged(api, a)
    pdf = await _staged(api, a, data=PDF, name="r.pdf", content_type="application/pdf")
    body = save_body("With files", attachment_ids=[image["id"], pdf["id"]])
    body["content"] = _doc_with(image["id"])
    res = await api.post(NOTES, json=body, headers=a)
    assert res.status_code == 201, res.text
    note = res.json()
    assert [x["id"] for x in note["attachments"]] == [image["id"], pdf["id"]]
    assert {x["status"] for x in note["attachments"]} == {"attached"}
    assert note["attachments"][0]["is_image"] is True
    assert note["attachment_count"] == 2
    row = await _row(owner, image["id"])
    assert row.note_id == uuid.UUID(note["id"]) and row.expires_at is None

    listed = (await api.get(NOTES, headers=a)).json()["items"]
    assert listed[0]["attachment_count"] == 2

    # An attached file cannot be discarded on its own...
    res = await api.delete(f"{ATTACHMENTS}/{pdf['id']}", headers=a)
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "ATTACHMENT_NOT_PENDING"

    # ...it goes when the note is saved without it.
    pdf_path = (await _row(owner, pdf["id"])).object_path
    save = save_body("With files", attachment_ids=[image["id"]])
    save["content"] = _doc_with(image["id"])
    res = await api.patch(
        f"{NOTES}/{note['id']}", json=save, headers=a | {"If-Match": f'"{note["version"]}"'}
    )
    assert res.status_code == 200, res.text
    assert [x["id"] for x in res.json()["attachments"]] == [image["id"]]
    assert await _row(owner, pdf["id"]) is None
    assert await _queued(owner) == [pdf_path]


async def test_deleting_a_note_queues_its_files(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, owner: AsyncEngine
) -> None:
    a = auth_headers(USER_A)
    image = await _staged(api, a)
    path = (await _row(owner, image["id"])).object_path
    note = (await api.post(NOTES, json=save_body(attachment_ids=[image["id"]]), headers=a)).json()
    assert (await api.delete(f"{NOTES}/{note['id']}", headers=a)).status_code == 204
    assert await _row(owner, image["id"]) is None
    assert await _queued(owner) == [path]


async def test_another_users_attachment_cannot_be_attached(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, owner: AsyncEngine
) -> None:
    theirs = await _staged(api, auth_headers(USER_A))
    res = await api.post(
        NOTES, json=save_body(attachment_ids=[theirs["id"]]), headers=auth_headers(USER_B)
    )
    assert res.status_code == 404
    assert res.json()["error"]["details"] == {
        "field": "attachment_ids",
        "missing_ids": [theirs["id"]],
    }
    assert (await _row(owner, theirs["id"])).status == "staged"


async def test_a_file_on_one_note_cannot_be_moved_to_another(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    a = auth_headers(USER_A)
    image = await _staged(api, a)
    first = await api.post(NOTES, json=save_body(attachment_ids=[image["id"]]), headers=a)
    assert first.status_code == 201
    second = await api.post(NOTES, json=save_body(attachment_ids=[image["id"]]), headers=a)
    assert second.status_code == 404


async def test_an_expired_staged_upload_cannot_be_attached(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, owner: AsyncEngine
) -> None:
    a = auth_headers(USER_A)
    image = await _staged(api, a)
    async with owner.begin() as conn:
        await conn.execute(
            text(
                "update app.note_attachments set expires_at = now() - interval '1 minute'"
                " where id = :id"
            ),
            {"id": image["id"]},
        )
    res = await api.post(NOTES, json=save_body(attachment_ids=[image["id"]]), headers=a)
    assert res.status_code == 404


async def test_content_may_only_refer_to_listed_attachments(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    a = auth_headers(USER_A)
    image = await _staged(api, a)
    body = save_body(attachment_ids=[])
    body["content"] = _doc_with(image["id"], kind="fileAttachment")
    assert (await api.post(NOTES, json=body, headers=a)).status_code == 422


async def test_a_failed_save_leaves_staged_files_staged(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, owner: AsyncEngine
) -> None:
    """Attach and the rest of the save are one transaction: an unknown tag fails the save, and
    the file stays staged."""
    a = auth_headers(USER_A)
    image = await _staged(api, a)
    body = save_body(attachment_ids=[image["id"]], tag_ids=[str(uuid.uuid4())])
    assert (await api.post(NOTES, json=body, headers=a)).status_code == 404
    assert (await _row(owner, image["id"])).status == "staged"


def _ooxml_docx() -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("[Content_Types].xml", "<Types/>")
        archive.writestr("word/document.xml", "<x/>")
    return buffer.getvalue()


async def test_office_documents_are_accepted(
    api: httpx.AsyncClient, auth_headers: AuthHeaders
) -> None:
    body = await _staged(
        api,
        auth_headers(USER_A),
        data=_ooxml_docx(),
        name="letter.docx",
        content_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    )
    assert body["content_type"].endswith("wordprocessingml.document")


async def test_a_stale_save_racing_a_newer_one_still_gets_the_conflict(
    api: httpx.AsyncClient, auth_headers: AuthHeaders, engine: AsyncEngine
) -> None:
    """US5 review round 2: while device A's save (removing file X) is still open, device B's
    stale save waits for it and then gets 409, not "file no longer available"."""
    a = auth_headers(USER_A)
    image = await _staged(api, a)
    note = (await api.post(NOTES, json=save_body(attachment_ids=[image["id"]]), headers=a)).json()
    v1 = f'"{note["version"]}"'
    note_id = uuid.UUID(note["id"])

    async with user_transaction(engine, claims_for(USER_A)) as conn:
        # Device A's save, not yet committed: it holds the note's lock.
        await notes_service.save_note(
            conn, USER_A, note_id, v1, NoteSave(**save_body(attachment_ids=[]))
        )
        stale = asyncio.create_task(
            api.patch(
                f"{NOTES}/{note['id']}",
                json=save_body("Old copy", attachment_ids=[image["id"]]),
                headers=a | {"If-Match": v1},
            )
        )
        await asyncio.sleep(1.0)  # B is now waiting for A's lock
        assert not stale.done()
    res = await asyncio.wait_for(stale, timeout=15)
    assert res.status_code == 409, res.text
    assert res.json()["error"]["code"] == "NOTE_VERSION_CONFLICT"
