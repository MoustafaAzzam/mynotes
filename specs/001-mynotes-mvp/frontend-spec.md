# MyNotes — Frontend Specification (source document)

> **Incorporated into `specs/001-mynotes-mvp` on 2026-12-02.** The original text is preserved
> below unchanged. The binding design is in [research.md](./research.md) (R6, R7, R8, R13, R16,
> R21), [contracts/ui-states.md](./contracts/ui-states.md), [data-model.md](./data-model.md)
> (editor state machine) and [plan.md](./plan.md) (source structure). Resolutions:
>
> | Topic | Resolution | Recorded in |
> |---|---|---|
> | `001-product`, `003-backend`, `004-database` references | = [spec.md](./spec.md), [backend-spec.md](./backend-spec.md), [database-spec.md](./database-spec.md) | — |
> | Routes (§3) | **Adopted as listed**; tag manager is a sidebar panel (no separate tags page) | research R21, plan.md |
> | Layout and UX principles (§2, §4) | Adopted: three/two/one-pane responsive layout, calm minimal design without copying proprietary assets, dialogs only for destructive/blocking decisions | research R21 |
> | Editor (§5) | **Tiptap**, gated by a spike (Next 14, extensions, serialization, paste, a11y, RTL, licence); Lexical compared only if the spike fails. Image/file nodes store an attachment id only. | research R6 |
> | Editor states (§6) | **Names adopted**: `clean`, `dirty`, `saving`, `saved`, `error`, `conflict` (+ session-expired / deleted-elsewhere overlays) | data-model.md, ui-states.md |
> | No autosave of pin/color/tags (§6 rule 1, §10) | **Owner decision: everything is saved only on Save.** No separate pin/color/tag endpoints; such changes make the draft dirty and bump the version on save. | research R7, openapi.yaml, spec.md |
> | Conflict (§6 rule 6) | Reload / **compare** (side-by-side) / reapply ("Use my version" → dirty → deliberate Save) | research R7, ui-states #9 |
> | Browser-local draft recovery (§6 rule 3) | Not proposed for the MVP; drafts are in memory only | research R21 |
> | Attachment retry without duplicates (§6) | Draft keeps staged attachment ids; Retry re-sends them | research R21 |
> | API client and state (§8, §9) | Typed client, AbortController, error-envelope mapping; TanStack Query + local state + small context; no global store | research R21 |
> | Search (§10) | 300 ms debounce, API-only results, URL-persisted list state | research R21 |
> | Performance (§12) | Editor via `next/dynamic` on note routes only; lazy images; incremental list loading | research R21 |
> | Testing (§13) | Adopted; Google OAuth E2E where the environment permits, otherwise callback unit test | research R21, quickstart.md |
> | Review wording (§14) | "Claude review" = the separate Claude Code review pass (constitution v2.0.0) | constitution |

---

**Version:** 1.0.0
**Status:** Draft technical specification based on approved product requirements
**Stack:** Next.js 14.x, TypeScript, React, Tailwind CSS, shadcn/ui
**Depends on:** `specs/001-product/spec.md`, `specs/003-backend/spec.md`, `specs/004-database/spec.md`

## 1. Purpose and scope

Define the browser application, user experience, routing, components, state, authentication integration, API consumption, accessibility, and frontend tests.

The frontend is a Next.js 14.x application in the MyNotes monorepo. It must not access application tables directly through Supabase. Supabase client usage is limited to supported Auth flows/session management unless an approved architecture decision changes this boundary.

## 2. User experience principles

- Calm, minimal, productivity-focused interface inspired by the interaction simplicity of Apple Notes; do not copy proprietary assets.
- Responsive layouts for desktop, tablet, and mobile.
- Light and dark themes, with system preference as the initial default and a user-selectable override.
- Consistent spacing, typography, colors, focus indicators, and interaction states.
- Keyboard accessibility and semantic HTML.
- Avoid unnecessary visual complexity and excessive modal dialogs.

## 3. Proposed routes

- `/` — redirect based on authentication state.
- `/login` — email/password login and Google sign-in.
- `/signup` — registration.
- `/auth/callback` — OAuth callback handling.
- `/auth/verify` — verification result/instructions as needed.
- `/auth/forgot-password` — request reset.
- `/auth/reset-password` — set new password.
- `/app` — authenticated notes workspace.
- `/app/notes/new` — new unsaved note draft.
- `/app/notes/[noteId]` — edit/view an owned note.
- `/app/profile` — profile and account settings.

Routing may be adjusted during implementation, but route access rules must remain.

## 4. Application layout

### Desktop
- Navigation/sidebar for notes, pinned notes, tags, and profile/settings.
- Main list pane for search, sort, and note results.
- Editor pane for selected note.
- Responsive handling for narrow desktop/tablet widths.

### Mobile
- Single-column navigation flow.
- Notes list and editor use separate navigable screens or an equivalent accessible pattern.
- Touch-friendly controls and no horizontal overflow.

### Shared UI
- Header/navigation.
- Theme switcher.
- Search input.
- Sort control.
- Note list item/card.
- Pinned indicator.
- Tag chips and tag manager.
- Color picker.
- Rich-text editor.
- Attachment picker/list.
- Save status and Save button.
- Delete confirmation dialog.
- Toast/inline feedback.
- Empty, loading, and error states.

## 5. Editor decision

**Recommended default: Tiptap**, subject to a short implementation spike before final dependency lock.

Reasons:
- Mature React integration and extension model.
- JSON document representation suitable for persistence.
- Supports common formatting and can be extended for image/file nodes.
- Fits the planned structured-content API.

The spike must verify Next.js 14 compatibility, required extensions, serialization, paste behavior, accessibility, and licensing/dependency constraints. If the spike fails, compare Lexical before changing the decision.

### Editor requirements
- Store/edit a structured JSON document.
- Support headings, bold, italic, underline, bullet/ordered lists, links, and attachment/image nodes.
- Validate that the document contains meaningful content, not only empty paragraphs.
- Do not treat editor-generated HTML as the canonical persisted format.
- Sanitize/validate any rendered HTML or embedded URL attributes; never trust stored rich-text JSON as safe markup.

## 6. Manual save behavior

The frontend owns the unsaved draft state.

Required states:
- `clean` — no changes since last successful load/save.
- `dirty` — unsaved modifications exist.
- `saving` — save request is in progress.
- `saved` — latest local revision was persisted.
- `error` — save failed; local draft remains intact.
- `conflict` — backend reports that the server version is newer.

Rules:
1. Do not autosave note title, content, tags, color, pin state, or attachment associations.
2. The Save button is enabled only when there are valid changes and no save is already in progress.
3. Keep the draft in client memory while editing. A browser-local recovery mechanism may be proposed separately, but it must not be described as server save and must respect the user's privacy.
4. Warn before navigation/closing when unsaved changes exist, using browser-supported mechanisms where applicable.
5. On save failure, preserve the draft and provide retry.
6. On conflict, offer a safe reload/compare/reapply path; do not silently overwrite.
7. After successful save, update the baseline and version returned by the API.
8. Creating a note is also a manual-save operation: the draft is not persisted until Save is selected.

### Attachment interaction
- Upload may occur before the note is saved into a temporary/staging location.
- The UI must clearly show pending uploads and their state.
- The save request associates successful staged uploads with the note.
- If the user abandons a draft, staged objects are eventually cleaned up.
- If note save fails, preserve enough state to retry association without duplicating files.

## 7. Authentication and session integration

- Use Supabase Auth client for email/password and Google OAuth flows.
- Configure OAuth callback URLs per environment.
- Support verification and password reset redirects.
- Protect authenticated routes and redirect unauthenticated users to login.
- Send the current access token as a Bearer token to FastAPI.
- Handle expired/invalid sessions consistently; refresh using supported Supabase Auth mechanisms.
- Never place service-role credentials in frontend environment variables.
- Do not assume hiding a route is authorization; FastAPI and RLS enforce access.

## 8. API client

- Centralize API calls in a typed client/service layer.
- Base URL comes from validated public runtime configuration.
- Attach access token to protected requests.
- Define typed request/response/error models from backend contracts.
- Support request cancellation where appropriate.
- Handle 401, 403, 404, 409, 413, 422, 429, and 5xx responses.
- Do not duplicate backend business rules as the sole validation layer; frontend validation is for usability.

## 9. Frontend state

Use the simplest maintainable state approach. Prefer:
- React component/local state for editor drafts and local interactions.
- A small shared context/store only for genuinely cross-cutting state such as session, theme, and workspace UI.
- Server/API data cache for notes and tags with explicit invalidation after successful mutations.
- Avoid introducing a large state-management dependency without a demonstrated need.

The note editor draft must be distinct from the last persisted server record.

## 10. Search, sorting, tags, pinning, and colors

- Search by title and content through the backend API; debounce input for usability without making local results authoritative.
- Sorting options: created date, modified date, title; ascending/descending.
- Pinned notes appear before unpinned notes in default ordering.
- Tag selection/filtering must be reflected in the API query.
- Color selection is a note property and is only persisted on explicit Save (or an explicitly separate confirmed action if product owner approves that UX).
- Maintain filters/sort state during normal navigation where practical.

## 11. Profile and attachments

- Profile page supports display name, avatar, email display, and account settings.
- Avatar and note files are private.
- Request upload/download operations through backend-defined authorized flows.
- Use short-lived signed URLs only when backend issues them after authorization.
- Show file name, size, upload progress, and failure state.
- Enforce client-side size/type checks for usability, while relying on backend/storage policy for security.

## 12. Accessibility and performance

- Use semantic elements, labels, keyboard navigation, visible focus, and accessible dialogs.
- Meet WCAG 2.1 AA as a target for core flows.
- Avoid blocking the entire workspace for non-critical requests.
- Paginate or incrementally load notes for large collections.
- Avoid unnecessary client-side JavaScript and large editor bundles on routes that do not need the editor.
- Optimize images and lazy-load non-critical content.

## 13. Testing

### Unit/component tests
- Form validation and auth states.
- Editor dirty/clean state transitions.
- Manual save and failure/retry.
- Unsaved-change warning.
- Conflict handling.
- Search/sort/tag controls.
- Delete confirmation.
- Theme and responsive components.
- Attachment upload states.

### End-to-end tests
- Register/login/logout.
- Google OAuth flow where test environment permits.
- Create a note, edit it, explicitly save, reload and verify persistence.
- Change a note without saving and verify it is not falsely reported as persisted.
- Search, sort, tag, pin, and color operations.
- Upload and access a private attachment.
- Permanently delete a note after confirmation.
- Verify mobile layout and keyboard-critical interactions.

## 14. Frontend acceptance criteria

Frontend is accepted when:
- All required routes and states are implemented.
- It uses only documented backend contracts for application data.
- No privileged secrets are shipped to the browser.
- Manual save semantics are correct and tested.
- Responsive and accessibility checks pass for core flows.
- Type checks, lint, component tests, and relevant Playwright tests pass.
- Claude review has no unresolved blocking/major findings.
