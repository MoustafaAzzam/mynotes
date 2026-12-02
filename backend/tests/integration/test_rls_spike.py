"""T031 — RLS execution-context spike (GATE for all user stories; research R2, R12; ADR-0001).

Runs against the local Supabase stack, connecting as `mynotes_api` THROUGH THE LOCAL
TRANSACTION POOLER (Supavisor), using the real `user_transaction` mechanism:

  (a) user B cannot read or update A's profile;
  (b) a query outside `user_transaction` sees nothing (`mynotes_api` has no grants);
  (c) claims never leak across pooled transactions (A/B interleaved 200 times, pool size 2);
  (d) records `lc_ctype` and `show_trgm` for Arabic (research R12 "Verification").
"""

from __future__ import annotations

import asyncio
import uuid

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.config import Settings
from app.core.db import user_transaction
from tests.integration.conftest import USER_A, USER_B, claims_for

pytestmark = pytest.mark.integration

ITERATIONS = 200


def test_connection_goes_through_the_pooler(local_settings: Settings) -> None:
    url = local_settings.database_url.get_secret_value()
    # Local Supavisor listens on 54329; the direct Postgres port is 54322.
    assert ":54329/" in url, (
        "DATABASE_URL must use the local transaction pooler, not the direct port"
    )
    assert "mynotes_api" in url


async def test_connected_role_is_least_privilege(engine: AsyncEngine) -> None:
    async with engine.connect() as conn:
        row = (
            await conn.execute(
                text(
                    "select current_user, r.rolinherit, r.rolbypassrls, r.rolsuper "
                    "from pg_roles r where r.rolname = current_user"
                )
            )
        ).one()
    assert row == ("mynotes_api", False, False, False)


# ---------------------------------------------------------------------------------- (a) ----


async def test_a_user_b_cannot_read_or_update_profile_of_a(engine: AsyncEngine) -> None:
    async with user_transaction(engine, claims_for(USER_B)) as conn:
        visible = (await conn.execute(text("select id from app.profiles"))).scalars().all()
        assert visible == [USER_B]
        rows = (
            await conn.execute(text("select 1 from app.profiles where id = :a"), {"a": USER_A})
        ).all()
        assert rows == []
        updated = await conn.execute(
            text("update app.profiles set display_name = 'pwned' where id = :a"), {"a": USER_A}
        )
        assert updated.rowcount == 0

    async with user_transaction(engine, claims_for(USER_A)) as conn:
        name = (
            await conn.execute(
                text("select display_name from app.profiles where id = :a"), {"a": USER_A}
            )
        ).scalar_one()
        assert name != "pwned"


async def test_a_user_b_cannot_insert_a_profile_for_a(engine: AsyncEngine) -> None:
    with pytest.raises(DBAPIError) as info:
        async with user_transaction(engine, claims_for(USER_B)) as conn:
            await conn.execute(text("insert into app.profiles (id) values (:a)"), {"a": USER_A})
    assert "row-level security" in str(info.value.orig).lower() or "42501" in str(info.value)


# ---------------------------------------------------------------------------------- (b) ----


async def test_b_query_outside_user_tx_sees_nothing(engine: AsyncEngine) -> None:
    async with engine.connect() as conn:
        with pytest.raises(DBAPIError) as info:
            await conn.execute(text("select * from app.profiles"))
    assert "permission denied" in str(info.value.orig).lower()


async def test_b_auth_schema_is_unusable_outside_user_tx(engine: AsyncEngine) -> None:
    # Stronger than "auth.uid() is null": without switching to `authenticated`, mynotes_api
    # cannot even resolve the auth schema.
    async with engine.connect() as conn:
        with pytest.raises(DBAPIError) as info:
            await conn.execute(text("select auth.uid()"))
    assert "permission denied for schema auth" in str(info.value.orig).lower()


# ---------------------------------------------------------------------------------- (c) ----


async def _probe(engine: AsyncEngine, user: uuid.UUID) -> tuple[uuid.UUID, list[uuid.UUID], str]:
    async with user_transaction(engine, claims_for(user)) as conn:
        uid = (await conn.execute(text("select auth.uid()"))).scalar_one()
        ids = list((await conn.execute(text("select id from app.profiles"))).scalars().all())
        role = (await conn.execute(text("select current_user"))).scalar_one()
    return uid, ids, role


async def _leftover_context(engine: AsyncEngine) -> tuple[str, str | None, str]:
    async with engine.connect() as conn:
        row = (
            await conn.execute(
                text(
                    "select current_user, nullif(current_setting('request.jwt.claims', true), ''),"
                    " current_setting('statement_timeout')"
                )
            )
        ).one()
    return row[0], row[1], row[2]


async def test_c_claims_never_leak_across_pooled_transactions(engine: AsyncEngine) -> None:
    for i in range(ITERATIONS):
        user = USER_A if i % 2 == 0 else USER_B
        uid, ids, role = await _probe(engine, user)
        assert uid == user, f"iteration {i}: auth.uid() leaked"
        assert ids == [user], f"iteration {i}: saw {ids}"
        assert role == "authenticated"
        # Between transactions the connection is back to plain mynotes_api with no claims.
        current_user, claims, _timeout = await _leftover_context(engine)
        assert current_user == "mynotes_api", f"iteration {i}: role leaked"
        assert claims is None, f"iteration {i}: claims leaked"


async def test_c_concurrent_interleaving_never_mixes_users(engine: AsyncEngine) -> None:
    users = [USER_A if i % 2 == 0 else USER_B for i in range(ITERATIONS)]
    results = await asyncio.gather(*(_probe(engine, u) for u in users))
    for user, (uid, ids, _role) in zip(users, results, strict=True):
        assert uid == user
        assert ids == [user]


async def test_c_failed_transaction_does_not_leak(engine: AsyncEngine) -> None:
    with pytest.raises(DBAPIError):
        async with user_transaction(engine, claims_for(USER_A)) as conn:
            await conn.execute(text("select 1/0"))
    current_user, claims, _ = await _leftover_context(engine)
    assert current_user == "mynotes_api"
    assert claims is None


async def test_c_statement_timeout_is_transaction_local(engine: AsyncEngine) -> None:
    async with user_transaction(engine, claims_for(USER_A), statement_timeout="10s") as conn:
        inside = (await conn.execute(text("select current_setting('statement_timeout')"))).scalar()
    assert inside == "10s"
    _, _, outside = await _leftover_context(engine)
    assert outside != "10s" or outside == "0"


# ---------------------------------------------------------------------------------- (d) ----


async def test_d_arabic_trigram_facts(
    engine: AsyncEngine, capsys: pytest.CaptureFixture[str]
) -> None:
    # The `extensions` schema is usable only as `authenticated`, i.e. inside user_tx.
    async with user_transaction(engine, claims_for(USER_A)) as conn:
        # Postgres 16+ no longer exposes lc_ctype as a setting; read it from pg_database.
        lc_ctype = (
            await conn.execute(
                text(
                    "select datctype || ' (provider ' || datlocprovider::text || ')' "
                    "from pg_database where datname = current_database()"
                )
            )
        ).scalar_one()
        trgm = (
            await conn.execute(text("select extensions.show_trgm('مرحبا بالعالم')"))
        ).scalar_one()
        latin = (await conn.execute(text("select extensions.show_trgm('hello')"))).scalar_one()
    with capsys.disabled():
        print(f"\n[R12] lc_ctype={lc_ctype!r}")
        print(f"[R12] show_trgm(Arabic 'marhaban bil-alam') -> {len(trgm)} trigrams")
        print(f"[R12] show_trgm('hello') -> {len(latin)} trigrams")
    assert len(latin) > 0
    # Arabic letters are classified as alphanumeric by this locale, so pg_trgm extracts
    # trigrams and the GIN index can narrow Arabic searches (research R12 index caveat).
    assert len(trgm) > 0
