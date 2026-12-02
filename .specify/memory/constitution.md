<!--
Sync Impact Report
==================
Amendment 2026-12-02: 1.0.0 → 2.0.0 (MAJOR)
- Redefined "AI-Assisted Development and Review": GLM 4.7 removed; Claude Code is now both
  implementer and reviewer, with mandatory separate fresh-context review passes (no
  self-approval in the implementation pass). Items 1–7 rewritten.
- Definition of Done: "GLM's implementation report" → "Claude Code's implementation report";
  "Claude's independent review" → "separate Claude Code review pass".
- Governance item 4 wording aligned.
- Bump rationale: backward-incompatible redefinition of a governance role (MAJOR).
- Dependent artifacts updated: specs/001-mynotes-mvp/plan.md (Constitution Check row VIII).

Initial adoption:
Version change: (unversioned template) → 1.0.0
Bump rationale: Initial adoption of a concrete constitution replacing the blank template (MAJOR baseline).

Principles (template placeholder → new title):
- [PRINCIPLE_1_NAME] → I. Product Principles
- [PRINCIPLE_2_NAME] → II. Architecture Boundaries
- [PRINCIPLE_3_NAME] → III. Security & Privacy (NON-NEGOTIABLE)
- [PRINCIPLE_4_NAME] → IV. Data Integrity & Persistence
- [PRINCIPLE_5_NAME] → V. API & Code Quality
- (added)            → VI. Testing & Quality Gates

Added sections:
- Approved Technology Constraints (from source Article II)
- Development Workflow & Delivery (from source Articles VIII, IX, X: AI-assisted
  development and review, Git/environments/delivery, Definition of Done)

Removed sections: none

Mapping to source articles: I→I, II→III, III→IV, IV→V, V→VI, VI→VII;
Tech Constraints→II; Workflow→VIII, IX, X; Governance→Governance and amendments.

Normative wording: "should" in source statements normalized to MUST where the source
intent was mandatory (e.g., logging correlation IDs).

Templates/dependent artifacts: not modified by this command (they read the constitution
at runtime). Reviewers SHOULD confirm plan-template "Constitution Check" gates align with
Principles I–VI and the Definition of Done.

Ratification: ratified 2026-12-02 by the project owner (v2.0.0); no deferred TODOs remain.
-->

# MyNotes Constitution

**Status**: Ratified
**Applies to**: Entire MyNotes monorepo, all environments, and all human/AI contributors

MyNotes is a private, responsive personal notes application. This constitution defines the
non-negotiable engineering, security, product, and collaboration rules for the project and is
the shared source of truth for frontend, backend, database, tests, and deployment.

If an implementation conflicts with this constitution, the implementation MUST change or an
explicitly approved amendment MUST be recorded. Coding agents MUST NOT silently reinterpret
product requirements or architectural decisions.

## Core Principles

### I. Product Principles

1. The MVP serves individual users. Each user's notes, tags, profile data, and attachments are
   private to that user.
2. The MVP is responsive web: desktop, tablet, and mobile browsers. Native mobile applications
   and team collaboration are out of scope.
3. Notes MUST be explicitly saved by the user. The application MUST NOT silently persist edits
   to a note.
4. A note has a mandatory title and mandatory content. The editor MUST prevent saving a note
   whose title or content is blank after trimming/normalization.
5. Deleting a note means permanent deletion after an explicit confirmation. There is no Trash,
   restore, or soft-delete feature in the MVP.
6. The product MUST remain straightforward for an individual user while avoiding architectural
   choices that block reasonable future extensions.
7. Accessibility, understandable feedback, and protection against accidental data loss are
   product requirements, not optional polish.

**Rationale**: Users trust a notes app with private thoughts; explicit save and explicit
deletion keep the user in control and make data loss observable and deliberate.

### II. Architecture Boundaries

1. Next.js owns presentation, browser interaction, client-side form feedback, and Supabase Auth
   client interactions needed for sign-in/session handling.
2. FastAPI owns application business rules, request validation, authorization checks,
   orchestration, and the public application API.
3. All note, tag, profile, and attachment metadata operations MUST go through FastAPI. The
   browser MUST NOT directly query application tables through Supabase Data APIs.
4. Supabase Auth is the identity provider. FastAPI MUST verify access tokens and derive the
   authenticated user identity from verified claims; it MUST NEVER trust a user ID supplied by
   the browser as proof of identity.
5. PostgreSQL is the durable source of truth for application records.
6. Supabase Storage holds file bytes; PostgreSQL stores attachment metadata and ownership
   references.
7. Frontend and backend communicate only through documented API contracts. Frontend code MUST
   NOT depend on undocumented database implementation details.
8. Modules MUST be cohesive with explicit boundaries. Avoid unnecessary abstractions,
   speculative generalization, and premature microservice patterns.

**Rationale**: A single enforcement point for business rules and authorization makes security
reviewable and keeps the frontend decoupled from storage details.

### III. Security & Privacy (NON-NEGOTIABLE)

1. Deny by default. Every protected endpoint and every private object access MUST require
   authentication and authorization.
2. Every user-owned record MUST have an owner identity linked to the Supabase Auth user.
3. PostgreSQL Row Level Security (RLS) MUST be enabled on every exposed user-owned table, and
   policies MUST enforce ownership. RLS is defense in depth, not a replacement for FastAPI
   authorization.
4. FastAPI MUST verify JWT signature, issuer, audience where applicable, expiry, and required
   claims using Supabase's supported signing-key/JWKS approach. Key rotation MUST be supported.
5. Never expose a Supabase service-role key, database password, Vault secret, or other
   privileged credential to the browser or commit one to source control.
6. Use the user's verified access token for user-scoped database/storage operations wherever
   supported so RLS evaluates the user's identity. Privileged service-role operations are
   restricted to narrowly scoped administrative workflows and MUST include explicit
   authorization and audit logging.
7. Storage buckets MUST be private. User attachments MUST NOT be public. Signed URLs, if used,
   MUST be short-lived and issued only after ownership authorization.
8. Uploaded file size, MIME type, extension, and filename MUST be validated and constrained.
   Client-provided MIME types are untrusted; inspect file signatures where practical.
9. Cross-user access (IDOR/BOLA) MUST be prevented by checking ownership on reads, updates,
   deletes, searches, tags, and attachments.
10. Apply safe CORS allowlists, security headers, rate limits on sensitive endpoints,
    parameterized database access, and bounded request sizes.
11. Do not log access tokens, passwords, secret values, note bodies, or uploaded file contents.
    Logs MUST use correlation IDs and non-sensitive metadata.
12. Account deletion MUST remove or schedule removal of the user's application data and storage
    objects, then delete the Auth identity according to a documented, retryable workflow.
13. Permanent note deletion MUST remove the note and its relational metadata. Storage cleanup
    MUST be reliable and retryable because PostgreSQL and object storage do not share one
    atomic transaction.
14. Secrets MUST be separated by environment. `.env.example` may contain names and safe
    placeholders only.

**Rationale**: The product's core promise is privacy; every layer must independently refuse
cross-user access, and secrets must never reach clients or source control.

### IV. Data Integrity & Persistence

1. Use UUID identifiers for application entities unless a documented reason requires otherwise.
2. Use foreign keys, unique constraints, check constraints, and indexes to enforce data
   integrity in PostgreSQL.
3. All schema changes MUST be version-controlled migrations. No manual production schema edits.
4. Store rich-text documents in a structured, versionable format (JSONB); also maintain
   normalized searchable text or an equivalent indexed representation for title/content search.
5. Store timestamps in UTC using timezone-aware database types. Convert to the user's locale
   only for display.
6. Manual save MUST be explicit and observable. The UI MUST distinguish saved, saving, failed,
   and unsaved states.
7. Use optimistic concurrency/version checks or an equivalent mechanism to prevent silent
   overwriting of newer edits from another device/session.
8. Attachment uploads MUST have a defined pending/staged-to-committed lifecycle. Failed or
   abandoned uploads MUST be cleaned up.
9. Permanent deletion MUST NOT leave indefinitely accessible orphaned files. Cleanup jobs MUST
   be idempotent and observable.

**Rationale**: The database enforces invariants that code alone can miss, and concurrency and
cleanup rules prevent silent data loss and leaked files.

### V. API & Code Quality

1. All API endpoints MUST be versioned and documented in OpenAPI.
2. Request and response schemas MUST be explicit. Do not expose ORM/database models directly as
   public API contracts.
3. Use consistent error response shapes and appropriate HTTP status codes.
4. Validate input at the API boundary and enforce business invariants in backend services
   and/or database constraints.
5. Use type hints in Python and strict TypeScript settings. Avoid `Any`/untyped escape hatches
   unless justified.
6. Keep configuration externalized and validate required configuration at startup.
7. Use structured logging and centralized exception handling. Do not swallow exceptions.
8. Collection endpoints MUST have pagination and bounded limits.
9. Dependencies MUST be pinned or constrained reproducibly, and dependency changes reviewed.
10. Code MUST be readable, formatted, linted, and free of known critical/high security defects
    before merge.

**Rationale**: Explicit, stable contracts and strict typing let frontend and backend evolve
independently and make defects visible early.

### VI. Testing & Quality Gates

1. Every feature MUST have acceptance criteria and automated tests at the appropriate layer.
2. Backend tests MUST cover validation, authorization, ownership isolation, business rules, and
   error paths.
3. Database tests/migration checks MUST verify constraints and RLS policies, including
   cross-user denial cases.
4. Frontend tests MUST cover important user interactions and UI states, including manual-save
   behavior and unsaved-change warnings.
5. Playwright MUST cover critical end-to-end journeys: registration/login, create/edit/save
   note, search/filter, attachment flow, and permanent deletion.
6. Tests MUST NOT rely on production data or production credentials.
7. A task is not complete merely because code compiles. Required tests MUST pass and the
   acceptance criteria MUST be demonstrated.
8. Do not weaken or delete a test merely to make a build pass without documenting and approving
   the reason.

**Rationale**: Privacy and data-loss guarantees are only real if they are continuously
verified, especially cross-user denial.

## Approved Technology Constraints

1. Frontend: Next.js **14.x**, TypeScript, React, Tailwind CSS, and shadcn/ui components where
   appropriate.
2. Backend: Python with FastAPI, implemented as a modular monolith.
3. Data platform: Supabase PostgreSQL.
4. Identity: Supabase Auth, supporting email/password and Google OAuth.
5. File storage: Supabase Storage using private buckets.
6. Secret storage: deployment environment/secret manager for runtime secrets; Supabase Vault
   only for secrets that specifically need database-managed encrypted storage. Vault is not a
   general substitute for deployment secret management.
7. API: versioned REST endpoints under `/api/v1`.
8. Testing: pytest for backend, Vitest and React Testing Library for frontend, and Playwright
   for end-to-end flows.
9. Deployment target: Vercel for the frontend, Supabase for managed data/auth/storage, and a
   Python-capable hosting service for FastAPI. Provider selection and production topology are
   finalized in the deployment plan.
10. The repository is a single monorepo. Do not split the application into microservices for
    the MVP.

No replacement of these technologies is permitted without an approved architecture decision
record (ADR).

## Development Workflow & Delivery

### AI-Assisted Development and Review

1. Claude Code is the sole AI agent: it is both the implementation agent and the reviewer. No
   other AI coding agent is used.
2. Implementation and review MUST be separate passes. The review MUST run in a fresh context
   (e.g., `/code-review` or a dedicated reviewer subagent/session) that reads the diff, the
   constitution and the specifications, not the implementer's reasoning. The implementation pass
   MUST NOT approve its own work, and the review MUST NOT merely rubber-stamp it.
3. Claude Code MUST read the constitution and relevant specifications before implementing or
   reviewing.
4. Claude Code MUST NOT invent requirements, alter architecture, add product features, or change
   contracts without recording a proposal and obtaining project-owner approval.
5. Each implemented task MUST produce an implementation report: changed files, implementation
   summary, tests run, test results, known limitations, and deviations.
6. The review pass MUST examine correctness, security, maintainability, specification
   compliance, tests, and unintended scope expansion.
7. Findings MUST be classified (blocking, major, minor, suggestion). Blocking and major findings
   MUST be resolved, and the fix re-reviewed, before task acceptance.
8. Agents MUST NOT claim tests, builds, migrations, deployments, or reviews succeeded unless
   they actually ran and observed the result.
9. Work MUST be divided into small, dependency-ordered tasks. Each task MUST have inputs,
   outputs, acceptance criteria, and verification steps.
10. Human project-owner approval is required for material scope, security, data model, or
    architecture changes.

### Git, Environments, and Delivery

1. Keep frontend, backend, Supabase migrations, specifications, and shared tooling in the
   monorepo.
2. Do not commit credentials, local databases, build artifacts, user data, or generated secrets.
3. Maintain `.env.example` files and setup documentation for each runnable application.
4. Support at least local development and production configuration; add staging when the
   deployment workflow requires it.
5. Database migrations MUST be reviewed and tested before production application.
6. Production deployments MUST be reproducible and have documented rollback/recovery steps.
7. README documentation MUST explain prerequisites, setup, environment variables, migrations,
   tests, and run commands.

### Definition of Done

A feature or task is Done only when all applicable conditions are met:

- It satisfies the approved specification and acceptance criteria.
- It follows this constitution and the agreed architecture.
- Authorization and cross-user isolation are tested.
- Validation and error states are handled.
- Automated tests are added and pass.
- Linting, type checks, and relevant builds pass.
- Database migrations and API contracts are updated where necessary.
- Documentation is updated.
- Claude Code's implementation report is available.
- The separate Claude Code review pass has no unresolved blocking or major findings.
- No secrets or sensitive user data are exposed.

## Governance

1. This constitution supersedes conflicting informal instructions.
2. Amendments MUST be explicit, versioned, and reviewed for impact on existing specifications,
   migrations, API contracts, and tests. A change to a constitutional principle requires a
   corresponding update to affected specs and tasks.
3. Versioning follows semantic versioning: MAJOR for backward-incompatible removals or
   redefinitions of principles; MINOR for new principles/sections or materially expanded
   guidance; PATCH for clarifications and wording fixes.
4. Compliance review: every plan MUST pass a Constitution Check, and every implementation
   review (the Claude Code review pass) MUST verify compliance with these principles and the Definition of
   Done. Deviations MUST be justified and approved by the project owner.
5. Ratification: the project owner ratified this constitution on 2026-12-02; it is binding
   project policy, changeable only through the amendment process above.

**Version**: 2.0.0 | **Ratified**: 2026-12-02 | **Last Amended**: 2026-12-02
