"""T125 — account deletion: the request over HTTP and the job that carries it out
(FR-PROFILE-06; research R11; data-model "app.account_deletion_requests", "State transitions";
backend-spec §10, §12 partial-failure tests).

Each test uses fresh throwaway auth users (a deleted account cannot be reused), created and
removed through the database owner. The job tests use fake Storage and Auth-admin clients so
every failure is under the test's control; one end-to-end test uses the real local Storage and
Auth with the local secret key (`backend/.env.jobs`).
"""

from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine
from structlog.testing import capture_logs

from app.integrations.supabase.storage import StorageClient, StorageError
from app.jobs.account_deletion import AdvanceResult, advance_account_deletions
from app.jobs.auth_admin import AuthAdminClient, AuthAdminError
from app.jobs.config import JobSettings
from app.jobs.service_db import create_service_engine
from app.main import create_app
from tests.integration.conftest import MintToken, _local_settings, paragraph_doc

pytestmark = pytest.mark.integration

PROFILE = "/api/v1/profile"
OWNER_URL = "postgresql+asyncpg://postgres:postgres@127.0.0.1:54322/postgres"
BUCKETS = ("note-attachments", "profile-avatars")
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR" + b"\x00" * 64
CONFIRM = {"confirm": "DELETE"}


# --- fakes --------------------------------------------------------------------------------------


class FakeStorage:
    """Objects per bucket; optional failures for listing and deleting."""

    def __init__(self, objects: dict[str, set[str]] | None = None) -> None:
        self.objects: dict[str, set[str]] = {b: set() for b in BUCKETS}
        for bucket, paths in (objects or {}).items():
            self.objects[bucket] |= paths
        self.list_error: StorageError | None = None
        self.delete_error: StorageError | None = None
        self.ignore_deletes = False  # Storage answers OK but keeps the objects
        self.extra_listed: list[str] = []  # paths listing returns although they are not real
        self.deleted: list[tuple[str, str]] = []

    async def list_objects(self, bucket: str, prefix: str) -> list[str]:
        if self.list_error is not None:
            raise self.list_error
        found = sorted(p for p in self.objects[bucket] if p.startswith(prefix))
        return found + [p for p in self.extra_listed if bucket == BUCKETS[0]]

    async def delete_objects(self, bucket: str, paths: list[str]) -> None:
        if self.delete_error is not None:
            raise self.delete_error
        for path in paths:
            self.deleted.append((bucket, path))
            if not self.ignore_deletes:
                self.objects[bucket].discard(path)


class FakeAuthAdmin:
    """Deletes the auth user like the Auth admin API would (app rows cascade)."""

    def __init__(self, owner: AsyncEngine) -> None:
        self.owner = owner
        self.error: AuthAdminError | None = None
        self.calls: list[uuid.UUID] = []

    async def delete_user(self, user_id: uuid.UUID) -> None:
        self.calls.append(user_id)
        if self.error is not None:
            raise self.error
        async with self.owner.begin() as conn:
            await conn.execute(text("delete from auth.users where id = :id"), {"id": user_id})


# --- fixtures and helpers -----------------------------------------------------------------------


@pytest.fixture
async def owner() -> AsyncIterator[AsyncEngine]:
    eng = create_service_engine(OWNER_URL)
    yield eng
    await eng.dispose()


NewUser = Callable[[], Awaitable[uuid.UUID]]


@pytest.fixture
async def new_user(owner: AsyncEngine) -> AsyncIterator[NewUser]:
    """Create throwaway auth users (profiles come from the auth trigger); remove every trace of
    them afterwards."""
    created: list[uuid.UUID] = []

    async def _make() -> uuid.UUID:
        user_id = uuid.uuid4()
        async with owner.begin() as conn:
            await conn.execute(
                text(
                    "insert into auth.users (instance_id, id, aud, role, email,"
                    " encrypted_password, email_confirmed_at, raw_app_meta_data,"
                    " raw_user_meta_data, created_at, updated_at, confirmation_token,"
                    " recovery_token, email_change_token_new, email_change)"
                    " values ('00000000-0000-0000-0000-000000000000', :id, 'authenticated',"
                    " 'authenticated', :email, extensions.crypt('password123',"
                    " extensions.gen_salt('bf')), now(),"
                    ' \'{"provider":"email","providers":["email"]}\','
                    " '{\"full_name\":\"Doomed\"}', now(), now(), '', '', '', '')"
                ),
                {"id": user_id, "email": f"del-{user_id}@test.local"},
            )
        created.append(user_id)
        return user_id

    yield _make

    if created:
        ids = {"ids": created}
        async with owner.begin() as conn:
            await conn.execute(
                text("select set_config('storage.allow_delete_query', 'true', true)")
            )
            await conn.execute(
                text(
                    "delete from storage.objects where bucket_id in"
                    " ('note-attachments', 'profile-avatars')"
                    " and (storage.foldername(name))[1] = any(cast(:ids as text[]))"
                ),
                {"ids": [str(u) for u in created]},
            )
            for table, column in (
                ("auth.users", "id"),
                ("app.account_deletion_requests", "user_id"),
                ("app.storage_cleanup_jobs", "user_id"),
                ("app.audit_events", "subject_user_id"),
            ):
                await conn.execute(
                    text(f"delete from {table} where {column} = any(:ids)"),  # noqa: S608
                    ids,
                )


async def _request(owner: AsyncEngine, user_id: uuid.UUID) -> Any:
    async with owner.connect() as conn:
        return (
            await conn.execute(
                text(
                    "select *, extract(epoch from next_attempt_at - now()) as due_s"
                    " from app.account_deletion_requests where user_id = :u"
                ),
                {"u": user_id},
            )
        ).one_or_none()


async def _insert_request(owner: AsyncEngine, user_id: uuid.UUID) -> None:
    async with owner.begin() as conn:
        await conn.execute(
            text("insert into app.account_deletion_requests (user_id) values (:u)"), {"u": user_id}
        )


async def _make_due(owner: AsyncEngine, user_id: uuid.UUID) -> None:
    async with owner.begin() as conn:
        await conn.execute(
            text(
                "update app.account_deletion_requests set next_attempt_at = now()"
                " where user_id = :u"
            ),
            {"u": user_id},
        )


async def _audit_actions(owner: AsyncEngine, user_id: uuid.UUID) -> list[tuple[str, str]]:
    async with owner.connect() as conn:
        rows = await conn.execute(
            text(
                "select actor, action from app.audit_events where subject_user_id = :u order by id"
            ),
            {"u": user_id},
        )
        return [(r.actor, r.action) for r in rows]


async def _app_row_counts(owner: AsyncEngine, user_id: uuid.UUID) -> dict[str, int]:
    counts = {}
    async with owner.connect() as conn:
        for table, column in (
            ("auth.users", "id"),
            ("app.profiles", "id"),
            ("app.notes", "user_id"),
            ("app.tags", "user_id"),
            ("app.note_attachments", "user_id"),
        ):
            counts[table] = (
                await conn.execute(
                    text(f"select count(*) from {table} where {column} = :u"),  # noqa: S608
                    {"u": user_id},
                )
            ).scalar_one()
    return counts


async def _give_data(owner: AsyncEngine, user_id: uuid.UUID) -> dict[str, set[str]]:
    """A note, a tag, an attached and a staged attachment, and an avatar; returns the object
    paths a real account would have in Storage."""
    note_id, att1, att2, avatar = uuid.uuid4(), uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    p1, p2 = f"{user_id}/{att1}/a.pdf", f"{user_id}/{att2}/b.png"
    avatar_path = f"{user_id}/{avatar}/me.png"
    async with owner.begin() as conn:
        await conn.execute(
            text(
                "insert into app.notes (id, user_id, title, content, content_text)"
                " values (:id, :u, 'Secret', cast(:doc as jsonb), 'secret')"
            ),
            {"id": note_id, "u": user_id, "doc": json.dumps(paragraph_doc("secret"))},
        )
        await conn.execute(
            text("insert into app.tags (user_id, name) values (:u, 'private')"), {"u": user_id}
        )
        for att_id, path in ((att1, p1), (att2, p2)):
            await conn.execute(
                text(
                    "insert into app.note_attachments (id, user_id, object_path,"
                    " original_filename, content_type, size_bytes)"
                    " values (:id, :u, :p, 'f', 'application/pdf', 10)"
                ),
                {"id": att_id, "u": user_id, "p": path},
            )
        await conn.execute(
            text(
                "update app.note_attachments set status = 'attached', note_id = :n,"
                " expires_at = null where id = :id"
            ),
            {"n": note_id, "id": att1},
        )
        await conn.execute(
            text("update app.profiles set avatar_path = :p where id = :u"),
            {"p": avatar_path, "u": user_id},
        )
    return {"note-attachments": {p1, p2}, "profile-avatars": {avatar_path}}


def _advance(
    owner: AsyncEngine,
    storage: Any,
    auth: Any,
    users: list[uuid.UUID],
    **options: Any,
) -> Awaitable[AdvanceResult]:
    """The job, limited to the test's users (the local database is shared)."""
    options.setdefault("final_sweep_delay", timedelta(0))
    return advance_account_deletions(owner, storage, auth, only_users=users, **options)


# --- DELETE /profile ----------------------------------------------------------------------------


@pytest.mark.parametrize(
    "body",
    [None, {}, {"confirm": "delete"}, {"confirm": "DELETE "}, {"confirm": "DELETE", "x": 1}],
    ids=["no-body", "empty", "lowercase", "trailing-space", "extra-field"],
)
async def test_deletion_needs_the_exact_confirmation(
    api: httpx.AsyncClient,
    mint_token: MintToken,
    new_user: NewUser,
    owner: AsyncEngine,
    body: dict[str, Any] | None,
) -> None:
    user_id = await new_user()
    headers = {"Authorization": f"Bearer {mint_token(user_id)}"}
    res = await api.request("DELETE", PROFILE, json=body, headers=headers)
    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "VALIDATION_ERROR"
    assert await _request(owner, user_id) is None
    assert (await api.get(PROFILE, headers=headers)).status_code == 200


async def test_deletion_needs_a_signed_in_user(api: httpx.AsyncClient) -> None:
    res = await api.request("DELETE", PROFILE, json=CONFIRM)
    assert res.status_code == 401


async def test_deletion_is_scheduled_and_locks_the_user_out(
    api: httpx.AsyncClient, mint_token: MintToken, new_user: NewUser, owner: AsyncEngine
) -> None:
    user_id = await new_user()
    headers = {"Authorization": f"Bearer {mint_token(user_id)}"}
    res = await api.request("DELETE", PROFILE, json=CONFIRM, headers=headers)
    assert res.status_code == 202, res.text
    body = res.json()
    assert body["status"] == "requested" and body["requested_at"]

    row = await _request(owner, user_id)
    assert row.status == "requested" and row.attempt_count == 0
    assert await _audit_actions(owner, user_id) == [
        (f"user:{user_id}", "account.deletion_requested")
    ]

    # The same token, and any new one, is refused at once...
    again = await api.get(PROFILE, headers=headers)
    assert again.status_code == 401
    assert again.json()["error"]["code"] == "ACCOUNT_DELETED"
    fresh = {"Authorization": f"Bearer {mint_token(user_id)}"}
    assert (await api.get("/api/v1/notes", headers=fresh)).json()["error"]["code"] == (
        "ACCOUNT_DELETED"
    )
    # ...also by an instance that did not take the request (it reads the database).
    other = create_app(_local_settings())
    try:
        transport = httpx.ASGITransport(app=other, raise_app_exceptions=False)
        async with httpx.AsyncClient(transport=transport, base_url="http://api.test") as client:
            res = await client.get(PROFILE, headers=fresh)
    finally:
        await other.state.jwks.aclose()
        await other.state.engine.dispose()
    assert res.status_code == 401 and res.json()["error"]["code"] == "ACCOUNT_DELETED"


async def test_a_repeated_request_is_idempotent(
    api: httpx.AsyncClient, mint_token: MintToken, new_user: NewUser, owner: AsyncEngine
) -> None:
    user_id = await new_user()
    headers = {"Authorization": f"Bearer {mint_token(user_id)}"}
    first, second = await asyncio.gather(
        api.request("DELETE", PROFILE, json=CONFIRM, headers=headers),
        api.request("DELETE", PROFILE, json=CONFIRM, headers=headers),
    )
    codes = sorted([first.status_code, second.status_code])
    assert codes in ([202, 202], [202, 401]), (first.text, second.text)
    accepted = [r.json()["requested_at"] for r in (first, second) if r.status_code == 202]
    assert len(set(accepted)) == 1
    async with owner.connect() as conn:
        count = await conn.execute(
            text("select count(*) from app.account_deletion_requests where user_id = :u"),
            {"u": user_id},
        )
        assert count.scalar_one() == 1
    assert await _audit_actions(owner, user_id) == [
        (f"user:{user_id}", "account.deletion_requested")
    ]


# --- the job ------------------------------------------------------------------------------------


async def test_the_job_removes_everything_and_completes(
    owner: AsyncEngine, new_user: NewUser
) -> None:
    user_id, bystander = await new_user(), await new_user()
    objects = await _give_data(owner, user_id)
    other_object = f"{bystander}/{uuid.uuid4()}/keep.png"
    storage = FakeStorage(
        objects | {"profile-avatars": objects["profile-avatars"] | {other_object}}
    )
    auth = FakeAuthAdmin(owner)
    await _insert_request(owner, user_id)

    result = await _advance(owner, storage, auth, [user_id, bystander])

    assert result.ran and result.completed == 1 and result.failed == 0
    row = await _request(owner, user_id)
    assert row.status == "completed" and row.completed_at is not None
    assert row.last_error_code is None
    assert all(
        not {p for p in paths if p.startswith(f"{user_id}/")} for paths in storage.objects.values()
    )
    assert other_object in storage.objects["profile-avatars"]
    assert auth.calls == [user_id]
    assert set((await _app_row_counts(owner, user_id)).values()) == {0}
    actions = [a for _, a in await _audit_actions(owner, user_id)]
    assert actions == ["account.storage_purged", "auth.user_deleted", "account.deletion_completed"]
    assert all(actor == "job:account_deletion" for actor, _ in await _audit_actions(owner, user_id))
    # The bystander was not touched.
    assert (await _app_row_counts(owner, bystander))["app.profiles"] == 1


async def test_a_completed_request_is_left_alone(owner: AsyncEngine, new_user: NewUser) -> None:
    user_id = await new_user()
    await _insert_request(owner, user_id)
    storage, auth = FakeStorage(), FakeAuthAdmin(owner)
    await _advance(owner, storage, auth, [user_id])
    calls = list(auth.calls)
    result = await _advance(owner, storage, auth, [user_id])
    assert result.processed == 0 and auth.calls == calls


async def test_a_final_sweep_waits_until_old_tokens_have_expired(
    owner: AsyncEngine, new_user: NewUser
) -> None:
    user_id = await new_user()
    await _insert_request(owner, user_id)
    storage, auth = FakeStorage(), FakeAuthAdmin(owner)

    await _advance(owner, storage, auth, [user_id], final_sweep_delay=timedelta(minutes=65))
    row = await _request(owner, user_id)
    assert row.status == "auth_deleted"
    assert 60 * 60 < row.due_s <= 65 * 60

    # A token issued before the auth user was deleted still works at Storage until it expires:
    # an avatar uploaded meanwhile is removed by the final sweep.
    late = f"{user_id}/{uuid.uuid4()}/late.png"
    storage.objects["profile-avatars"].add(late)
    assert (await _advance(owner, storage, auth, [user_id])).processed == 0  # not due yet
    await _make_due(owner, user_id)
    await _advance(owner, storage, auth, [user_id])
    assert late not in storage.objects["profile-avatars"]
    assert (await _request(owner, user_id)).status == "completed"


async def test_a_storage_failure_backs_off_and_resumes(
    owner: AsyncEngine, new_user: NewUser
) -> None:
    user_id = await new_user()
    objects = await _give_data(owner, user_id)
    await _insert_request(owner, user_id)
    storage, auth = FakeStorage(objects), FakeAuthAdmin(owner)
    storage.list_error = StorageError("STORAGE_5XX")

    result = await _advance(owner, storage, auth, [user_id])
    assert result.failed == 1
    row = await _request(owner, user_id)
    assert row.status == "requested"
    assert row.attempt_count == 1 and row.last_error_code == "STORAGE_5XX"
    assert 0 < row.due_s <= 60
    assert auth.calls == []  # never deletes the identity before the files are gone
    assert (await _app_row_counts(owner, user_id))["app.notes"] == 1

    storage.list_error = None
    assert (await _advance(owner, storage, auth, [user_id])).processed == 0  # backing off
    await _make_due(owner, user_id)
    await _advance(owner, storage, auth, [user_id])
    row = await _request(owner, user_id)
    assert row.status == "completed" and row.last_error_code is None
    assert all(not paths for paths in storage.objects.values())


async def test_objects_that_survive_the_delete_are_a_failure(
    owner: AsyncEngine, new_user: NewUser
) -> None:
    user_id = await new_user()
    objects = await _give_data(owner, user_id)
    await _insert_request(owner, user_id)
    storage, auth = FakeStorage(objects), FakeAuthAdmin(owner)
    storage.ignore_deletes = True

    await _advance(owner, storage, auth, [user_id])
    row = await _request(owner, user_id)
    assert row.status == "requested" and row.last_error_code == "STORAGE_NOT_EMPTY"
    assert auth.calls == []


async def test_a_listed_path_outside_the_users_folder_is_never_deleted(
    owner: AsyncEngine, new_user: NewUser
) -> None:
    user_id = await new_user()
    await _insert_request(owner, user_id)
    storage, auth = FakeStorage(), FakeAuthAdmin(owner)
    storage.extra_listed = [f"{user_id}/../{uuid.uuid4()}/x.png"]

    await _advance(owner, storage, auth, [user_id])
    assert storage.deleted == []
    row = await _request(owner, user_id)
    assert row.status == "requested" and row.last_error_code == "UNSAFE_PATH"


async def test_an_auth_admin_failure_backs_off_and_resumes(
    owner: AsyncEngine, new_user: NewUser
) -> None:
    user_id = await new_user()
    await _insert_request(owner, user_id)
    storage, auth = FakeStorage(), FakeAuthAdmin(owner)
    auth.error = AuthAdminError("AUTH_TIMEOUT")

    await _advance(owner, storage, auth, [user_id])
    row = await _request(owner, user_id)
    assert row.status == "storage_purged"
    assert row.attempt_count == 1 and row.last_error_code == "AUTH_TIMEOUT"
    assert (await _app_row_counts(owner, user_id))["auth.users"] == 1

    auth.error = None
    await _make_due(owner, user_id)
    await _advance(owner, storage, auth, [user_id])
    row = await _request(owner, user_id)
    assert row.status == "completed" and row.attempt_count == 0
    assert set((await _app_row_counts(owner, user_id)).values()) == {0}


async def test_persistent_failures_raise_an_alert(owner: AsyncEngine, new_user: NewUser) -> None:
    user_id = await new_user()
    await _insert_request(owner, user_id)
    async with owner.begin() as conn:
        await conn.execute(
            text("update app.account_deletion_requests set attempt_count = 9 where user_id = :u"),
            {"u": user_id},
        )
    storage, auth = FakeStorage(), FakeAuthAdmin(owner)
    storage.list_error = StorageError("STORAGE_TIMEOUT")

    with capture_logs() as logs:
        await _advance(owner, storage, auth, [user_id])
    alerts = [e for e in logs if e.get("alert") is True]
    assert alerts and alerts[0]["log_level"] == "error"
    assert alerts[0]["attempts"] == 10 and alerts[0]["code"] == "STORAGE_TIMEOUT"
    assert (await _request(owner, user_id)).due_s > 5 * 60 * 60  # capped at 6 h


async def test_overlapping_runs_do_not_both_work(owner: AsyncEngine, new_user: NewUser) -> None:
    user_id = await new_user()
    await _insert_request(owner, user_id)
    async with owner.connect() as holder, holder.begin():
        await holder.execute(
            text(
                "select pg_advisory_xact_lock("
                "hashtextextended('app.jobs:advance_account_deletions', 0))"
            )
        )
        result = await _advance(owner, FakeStorage(), FakeAuthAdmin(owner), [user_id])
    assert result.ran is False
    assert (await _request(owner, user_id)).status == "requested"


# --- end to end with the real local Storage and Auth -----------------------------------------


async def test_end_to_end_with_real_storage_and_auth(
    api: httpx.AsyncClient, mint_token: MintToken, new_user: NewUser, owner: AsyncEngine
) -> None:
    try:
        settings = JobSettings()
    except Exception:
        pytest.fail("backend/.env.jobs with the local secret key is required (see .env.example)")
    if settings.supabase_url.host not in {"127.0.0.1", "localhost"}:
        pytest.fail("this test must run against the local stack only")

    user_id = await new_user()
    headers = {"Authorization": f"Bearer {mint_token(user_id)}"}
    put = await api.put(
        "/api/v1/profile/avatar", files={"file": ("me.png", PNG, "image/png")}, headers=headers
    )
    assert put.status_code == 200, put.text
    up = await api.post(
        "/api/v1/attachments", files={"file": ("x.png", PNG, "image/png")}, headers=headers
    )
    assert up.status_code == 201, up.text
    assert (await api.request("DELETE", PROFILE, json=CONFIRM, headers=headers)).status_code == 202

    storage = StorageClient.for_service(
        settings.supabase_base_url, settings.supabase_secret_key.get_secret_value()
    )
    auth = AuthAdminClient(
        settings.supabase_base_url, settings.supabase_secret_key.get_secret_value()
    )
    try:
        result = await _advance(owner, storage, auth, [user_id])
    finally:
        await storage.aclose()
        await auth.aclose()

    assert result.completed == 1, await _request(owner, user_id)
    async with owner.connect() as conn:
        left = await conn.execute(
            text("select count(*) from storage.objects where (storage.foldername(name))[1] = :u"),
            {"u": str(user_id)},
        )
        assert left.scalar_one() == 0
    assert set((await _app_row_counts(owner, user_id)).values()) == {0}


async def test_a_setup_failure_stops_the_run(owner: AsyncEngine, new_user: NewUser) -> None:
    """US6 review: a wrong key or missing bucket fails every request the same way, so only the
    first one spends an attempt; the others wait untouched for the fix."""
    first, second = await new_user(), await new_user()
    await _insert_request(owner, first)
    await _insert_request(owner, second)
    storage, auth = FakeStorage(), FakeAuthAdmin(owner)
    storage.list_error = StorageError("STORAGE_AUTH")

    result = await _advance(owner, storage, auth, [first, second])
    assert result.processed == 1 and result.failed == 1 and result.skipped == 1
    rows = [await _request(owner, u) for u in (first, second)]
    assert sorted(r.attempt_count for r in rows) == [0, 1]
    untouched = next(r for r in rows if r.attempt_count == 0)
    assert untouched.last_error_code is None and untouched.due_s <= 0


async def test_a_storage_setup_failure_still_lets_auth_steps_run(
    owner: AsyncEngine, new_user: NewUser
) -> None:
    """US6 review round 2: a broken bucket pauses only the storage steps; a request already
    purged still gets its auth user deleted."""
    first, purged = await new_user(), await new_user()
    await _insert_request(owner, first)
    async with owner.begin() as conn:
        await conn.execute(
            text(
                "insert into app.account_deletion_requests (user_id, status)"
                " values (:u, 'storage_purged')"
            ),
            {"u": purged},
        )
    storage, auth = FakeStorage(), FakeAuthAdmin(owner)
    storage.list_error = StorageError("STORAGE_NO_BUCKET")

    result = await _advance(owner, storage, auth, [first, purged])
    assert result.failed == 1
    assert auth.calls == [purged]
    assert (await _request(owner, purged)).status == "auth_deleted"
    assert (await _request(owner, first)).attempt_count == 1


async def test_requests_left_when_both_services_break_count_as_skipped(
    owner: AsyncEngine, new_user: NewUser
) -> None:
    """US6 review round 4: the run's numbers show every request left waiting."""
    users = [await new_user() for _ in range(3)]
    for user in users:
        await _insert_request(owner, user)
    storage, auth = FakeStorage(), FakeAuthAdmin(owner)
    storage.list_error = StorageError("STORAGE_AUTH")
    auth.error = AuthAdminError("AUTH_FORBIDDEN")
    # The first user's request is already purged, so it needs only the auth service.
    async with owner.begin() as conn:
        await conn.execute(
            text(
                "update app.account_deletion_requests set status = 'storage_purged',"
                " next_attempt_at = now() - interval '1 minute' where user_id = :u"
            ),
            {"u": users[0]},
        )
    result = await _advance(owner, storage, auth, users)
    assert result.processed == 2 and result.failed == 2
    assert result.skipped == 1
