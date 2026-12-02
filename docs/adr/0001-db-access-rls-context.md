# ADR-0001: Backend database access with per-request RLS context

- **Status**: Accepted (2026-12-02)
- **Context**: The constitution (Art. III.2–3, IV.3, IV.6) requires all data operations to go
  through FastAPI, RLS on every user-owned table, and the user's identity to drive user-scoped
  operations. Saving a note must atomically check the version, update content and commit or
  remove attachments.
- **Decision**:
  - FastAPI uses SQLAlchemy 2 async Core + asyncpg over the Supavisor transaction pooler.
  - Each user request runs in one transaction that first sets `role = authenticated` and
    `request.jwt.claims` (from the verified JWT) with `set_config(..., true)`. RLS then
    evaluates `auth.uid()` as that user. Repositories still filter by `user_id`.
  - The web service logs in as `mynotes_api` (`LOGIN NOINHERIT`, member of `authenticated`
    only, no `BYPASSRLS`, no own grants).
  - Application tables live in schema `app`, which is not exposed through the Supabase Data API.
  - Background jobs use a separate privileged connection that lives only in `app/jobs/`, and
    they audit every action.
- **Verification gate**: the owner's backend spec (§3) requires proof against real Supabase
  RLS behavior before feature work. A Phase 2 spike demonstrates cross-user denial, no access
  outside `user_tx`, and no claim leakage across pooled transactions. Owner confirmed this
  option over the Data API client on 2026-12-02.
- **Consequences**:
  - (+) Transactions, full SQL, and RLS enforced as the user.
  - (+) The browser cannot reach tables directly.
  - (−) Every request needs the `user_tx` dependency. Mitigated by a lint/test that every router
    depends on it.
  - (−) The pooler needs the asyncpg prepared-statement cache disabled.
- **Alternatives rejected**:
  - supabase-py / PostgREST: no multi-statement transactions, and tables would have to be exposed.
  - Service-role access everywhere: violates IV.6.
