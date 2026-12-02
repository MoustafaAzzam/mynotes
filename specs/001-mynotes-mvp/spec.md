# Feature Specification: MyNotes MVP — Private Personal Notes

**Feature Branch**: `001-mynotes-mvp`

**Created**: 2026-12-02

**Status**: Draft

**Input**: User description: "MyNotes — Product Requirements Specification v1.0.0 (approved product
baseline): a private personal notes application for responsive web browsers where users register,
sign in, create and manage rich-text notes with explicit manual save, attach files, organize with
tags, pin and color notes, search and sort, manage their profile, and delete notes permanently.
Individual-user only; collaboration and sharing out of scope."

## Scope

**In scope (MVP)**: account registration and sign-in (email/password and Google), email
verification, password reset, sign-out, persistent sessions; profile (display name, avatar,
email view, account settings, account deletion); rich-text notes with explicit manual save,
validation, conflict protection, pin, color, timestamps, and permanent deletion; image and file
attachments; private tags; search; sorting; light/dark themes; responsive desktop/tablet/mobile
browser layouts; accessible controls.

**Out of scope (MVP)**: team accounts, shared notes, collaborative editing, public publishing,
native mobile apps, offline synchronization, AI note generation/summarization, Trash/restore or
soft delete, advanced version history, autosave.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Secure account access (Priority: P1)

A visitor creates an account with email and password (or with their Google account), verifies
their email as required, signs in, stays signed in across page refreshes and on their other
devices, can reset a forgotten password, and can sign out. Anyone who is not signed in cannot
reach any private page or data.

**Why this priority**: Every other capability depends on a verified identity, and privacy is the
product's core promise. Without it nothing can be stored safely.

**Independent Test**: Register a new account, complete verification, sign in, refresh the page,
sign out, and confirm that private pages redirect to sign-in when signed out. Delivers a working,
secure account even before notes exist.

**Acceptance Scenarios**:

1. **Given** a new visitor, **When** they register with a valid email and an acceptable password,
   **Then** the account is created and the email verification flow is initiated.
2. **Given** a verified user, **When** they sign in with correct credentials, **Then** they reach
   their own notes area.
3. **Given** a visitor with a Google account, **When** they choose "Continue with Google" and
   approve, **Then** they are signed in (creating an account on first use).
4. **Given** a user who forgot their password, **When** they request a reset and follow the reset
   link, **Then** they can set a new password and sign in with it; the old password no longer works.
5. **Given** a signed-in user, **When** they refresh the page or return later within the session
   lifetime, **Then** they remain signed in.
6. **Given** a signed-in user, **When** they sign out, **Then** private pages are no longer
   accessible from that browser without signing in again.
7. **Given** a visitor who is not signed in, **When** they open any private page or request any
   private data, **Then** access is refused and they are directed to sign in.
8. **Given** sign-in with wrong credentials, **When** they submit, **Then** a generic error is shown
   that does not reveal whether the email is registered.

---

### User Story 2 - Write and save notes deliberately (Priority: P1)

A signed-in user creates a note with a title and rich-text content (headings, bold, italic,
underline, lists, links), edits existing notes, and saves only when they press Save. The editor
always shows whether the note is saved, unsaved, saving, or failed to save, warns before leaving
with unsaved changes, refuses to save a blank title or blank content, and never silently
overwrites a newer version saved from another device.

**Why this priority**: Writing and reliably saving notes is the core product value. Together with
Story 1 this forms the smallest viable product.

**Independent Test**: Create a note, edit it, observe unsaved state, save, reload and verify
content; attempt to save blank fields; simulate a failed save and a stale-version save.

**Acceptance Scenarios**:

1. **Given** a new note draft, **When** the user edits title/content without saving and refreshes
   or leaves, **Then** the app never implies the changes were persisted, and a new unsaved draft is
   not stored.
2. **Given** a note with unsaved changes, **When** the user tries to navigate away or close the
   page, **Then** they are warned and can choose to stay or discard.
3. **Given** a valid dirty note, **When** the user selects Save and saving succeeds, **Then** the
   "saved" state is shown, the last-modified time updates, and reloading shows the saved content
   with its formatting intact.
4. **Given** a title or content that is empty or whitespace-only, **When** the user tries to save,
   **Then** saving is blocked and a clear validation message identifies the field.
5. **Given** a save that fails (e.g., network error), **Then** the editor keeps the unsaved content,
   shows a "save failed" state, and offers a retry.
6. **Given** the note was saved more recently on another device/session, **When** the user saves an
   older version, **Then** the save is rejected, a conflict state with a side-by-side comparison is
   shown, and the newer version is never overwritten unless the user deliberately chooses their
   version and saves again.
7. **Given** a saved note, **Then** its creation and last-modified timestamps are displayed in the
   user's local time.
8. **Given** an authenticated user, **When** they request another user's note (e.g., by guessing its
   identifier), **Then** the request is denied without disclosing whether the note exists or any of
   its content.

---

### User Story 3 - Organize and find notes (Priority: P2)

A user pins important notes, assigns optional colors, creates/renames/deletes their own tags,
assigns several tags to a note, filters by tag, searches by words in the title or body, and sorts
by creation date, last-modified date, or title in either direction. Pinned notes always appear
before unpinned ones.

**Why this priority**: Retrieval becomes essential once a user has more than a handful of notes,
but the product is usable without it.

**Independent Test**: With several saved notes, pin one, color one, tag two, then verify filtering,
search, sort orders, and that pinned notes lead the list — all after a reload.

**Acceptance Scenarios**:

1. **Given** an owned note, **When** the user pins it and selects Save, **Then** it appears in the
   pinned group ahead of unpinned notes, including after reload; unpinning and saving returns
   it to the regular group. Pinning without saving marks the note as having unsaved changes
   and persists nothing.
2. **Given** an owned note, **When** the user assigns a color from the palette (or clears it) and
   selects Save, **Then** the color is shown in the list and editor after reload.
3. **Given** a note and a tag, **When** the user assigns the tag and selects Save, **Then** filtering
   by that tag returns the note; removing the assignment and saving removes it from that filter.
4. **Given** an existing tag, **When** the user renames it, **Then** all notes with that tag show the
   new name; **When** the user deletes it, **Then** it is removed from all notes and the notes
   themselves remain.
5. **Given** notes with different titles and content, **When** the user searches a term, **Then**
   only the user's own notes whose title or body text contains the term are returned.
6. **Given** a search with no matches, **Then** a "no results" state is shown with a way to clear
   the search.
7. **Given** notes with different timestamps/titles, **When** the user changes the sort field or
   direction, **Then** results follow that order within the pinned and unpinned groups.
8. **Given** two users with similar notes and tags, **Then** search, filters, sort, and tag lists
   never show any record belonging to the other user, and a user cannot attach another user's tag.

---

### User Story 4 - Permanently delete notes (Priority: P2)

A user deletes a note they own after confirming the action. The note, its tag assignments, and its
attachments are gone for good; there is no Trash or restore.

**Why this priority**: Users need to remove data they no longer want, and deletion must be safe
against accidents.

**Independent Test**: Delete a note with tags and an attachment, cancel once, then confirm; verify
the note and attachment are no longer retrievable.

**Acceptance Scenarios**:

1. **Given** an owned note, **When** the user chooses Delete, **Then** a confirmation explains the
   deletion is permanent; cancelling leaves the note unchanged.
2. **Given** the user confirms deletion, **Then** the note no longer appears anywhere, cannot be
   opened by direct link, and its attachments can no longer be accessed.
3. **Given** the stored files of a deleted note fail to be removed at first, **Then** removal is
   retried until it completes, and the files are never accessible in the meantime.

---

### User Story 5 - Attach images and files (Priority: P3)

A user adds images and other files to a note, sees upload progress and failures, and can open,
download, or remove attachments. Only the owner can ever access them.

**Why this priority**: Valuable enrichment, but notes are useful without attachments.

**Independent Test**: Attach an allowed file, save the note, reload and download it; attempt a
disallowed type and an oversized file; attempt access as another user.

**Acceptance Scenarios**:

1. **Given** a valid allowed file, **When** the user attaches it and saves the note, **Then** the
   attachment is associated with the note and can be viewed/downloaded by its owner after reload.
2. **Given** an upload in progress, **Then** progress is shown; on failure a clear error and retry
   option are shown; on success it is marked complete.
3. **Given** a file over the size limit or of a disallowed type (including a file whose content does
   not match its claimed type), **When** the user attaches it, **Then** it is rejected with a message
   stating the limit or allowed types.
4. **Given** a file attached to a note that is then never saved (draft discarded or abandoned),
   **Then** the uploaded file is cleaned up automatically and never becomes part of a note.
5. **Given** another signed-in user or an anonymous visitor, **When** they try to access the
   attachment (including with a previously obtained link after it expires), **Then** access is
   denied.
6. **Given** an attached file, **When** the owner removes it and saves, **Then** it is no longer
   associated with the note or accessible.

---

### User Story 6 - Manage profile and account (Priority: P3)

A user views their profile, sees their registered email, updates their display name, uploads,
replaces, or removes an avatar, opens account settings, and can permanently delete their account
after explicit confirmation.

**Why this priority**: Expected account hygiene, but not required to take notes.

**Independent Test**: Change display name and avatar, reload to verify; remove avatar; request
account deletion and verify sign-in and data access are no longer possible.

**Acceptance Scenarios**:

1. **Given** a signed-in user, **When** they open their profile, **Then** they see display name,
   avatar (or a default placeholder), and registered email.
2. **Given** the user updates display name and/or avatar, **Then** the updated profile is shown after
   reload; removing the avatar restores the default placeholder.
3. **Given** the user requests account deletion, **When** they explicitly confirm (e.g., re-typing a
   confirmation phrase), **Then** they are signed out, can no longer sign in with that account, and
   all their notes, tags, attachments, and avatar are removed; if any removal step fails it is
   retried until complete.
4. **Given** the user cancels the account deletion confirmation, **Then** nothing changes.

---

### User Story 7 - Comfortable use on any device and theme (Priority: P3)

A user works in light or dark theme on desktop, tablet, or phone, using a keyboard or touch, with
clear loading, empty, success, validation, and error feedback throughout.

**Why this priority**: Cross-cutting quality that the constitution treats as a product
requirement; delivered alongside the stories above and verified separately.

**Independent Test**: Run the core flows at phone, tablet, and desktop widths in both themes using
only the keyboard; verify every listed UI state appears when triggered.

**Acceptance Scenarios**:

1. **Given** any supported screen size, **Then** all core flows are usable without horizontal
   scrolling or hidden controls.
2. **Given** the user switches theme, **Then** the whole app updates and the choice is remembered on
   that device; first visit follows the device's system preference.
3. **Given** keyboard-only use, **Then** every interactive control is reachable, has a visible focus
   indicator, and has an accessible name.
4. **Given** the session expires while editing, **Then** the user is told to sign in again and their
   unsaved edits are not lost from the open editor.

---

### Edge Cases

- Title or content consisting only of spaces, line breaks, or empty formatting (e.g., an empty
  list item) is treated as blank and cannot be saved.
- Very long titles or very large notes: titles are limited (see Assumptions); a note exceeding the
  maximum size is rejected with a clear message and the unsaved content stays in the editor.
- Two tabs on the same device edit the same note: treated exactly like two devices (conflict on
  the stale save).
- The note is deleted on another device while being edited here: saving reports that the note no
  longer exists and keeps the unsaved content available for the user to copy.
- Network drops mid-save: the save is reported as failed (never as saved) and retry is offered.
- Session expires mid-edit or mid-upload: user is prompted to sign in; unsaved editor content is
  preserved in the open page.
- Creating a tag whose name already exists for that user (case-insensitive): rejected with a
  message; the same tag name may exist for different users independently.
- Deleting a tag that is assigned to notes: assignments are removed; notes are kept.
- Searching with special characters or an empty query: special characters are treated literally;
  an empty query shows the normal list.
- Uploading a file whose extension or declared type does not match its actual content: rejected.
- Filename containing unsafe characters or path segments: stored safely; displayed name is
  sanitized.
- User signs up with email/password and later uses Google with the same email (or vice versa):
  handled per the identity provider's account-linking configuration without creating a second
  set of notes.
- Visitor uses an expired or already-used verification or password-reset link: a clear message is
  shown with a way to request a new link.
- User has zero notes: a "no notes yet" empty state with a create action is shown.

## Requirements *(mandatory)*

Requirement IDs follow the approved product baseline for traceability.

### Functional Requirements

**Authentication and account**

- **FR-AUTH-01**: Visitors MUST be able to register with email and password.
- **FR-AUTH-02**: Users MUST be able to sign in with email and password.
- **FR-AUTH-03**: Visitors MUST be able to sign in or register through Google.
- **FR-AUTH-04**: The system MUST require email verification for email/password accounts according
  to the configured identity-provider policy before granting access to notes.
- **FR-AUTH-05**: Users MUST be able to request a password reset and complete it via a time-limited
  link.
- **FR-AUTH-06**: Users MUST be able to sign out, ending the session in that browser.
- **FR-AUTH-07**: The system MUST keep a secure session across page refreshes and allow the same
  account to be used on multiple supported devices.
- **FR-AUTH-08**: Unauthenticated users MUST NOT be able to access any private page or private data;
  they are directed to sign in.

**Profile**

- **FR-PROFILE-01**: Users MUST be able to view their profile details.
- **FR-PROFILE-02**: Users MUST be able to update their display name.
- **FR-PROFILE-03**: Users MUST be able to upload, replace, and remove an avatar image.
- **FR-PROFILE-04**: Users MUST be able to view their registered email.
- **FR-PROFILE-05**: Users MUST be able to access an account settings area.
- **FR-PROFILE-06**: Users MUST be able to request account deletion with explicit confirmation; the
  deletion MUST remove all of the user's data and files and the identity itself, and MUST be
  retried until complete if any step fails.

**Notes**

- **FR-NOTE-01**: Users MUST be able to create a note with a mandatory title and mandatory content.
- **FR-NOTE-02**: Users MUST be able to edit notes they own.
- **FR-NOTE-03**: Note changes MUST be persisted only after an explicit Save action; no autosave.
- **FR-NOTE-04**: The editor MUST show unsaved, saving, saved, and save-failed states.
- **FR-NOTE-05**: The system MUST warn before navigating away from a note with unsaved changes.
- **FR-NOTE-06**: The system MUST prevent saving a title or content that is empty after trimming
  whitespace and removing empty formatting.
- **FR-NOTE-07**: Users MUST be able to permanently delete an owned note only after confirmation.
- **FR-NOTE-08**: The MVP MUST NOT provide Trash, restore, or soft-delete.
- **FR-NOTE-09**: Users MUST be able to pin and unpin owned notes; the change is persisted only by
  an explicit Save, like any other note edit.
- **FR-NOTE-10**: Users MUST be able to assign or clear an optional color from a fixed palette;
  persisted only by an explicit Save.
- **FR-NOTE-11**: The system MUST display creation and last-modified timestamps in the user's local
  time.
- **FR-NOTE-12**: The system MUST reject a save based on an outdated version of a note and present a
  conflict state, preventing silent lost updates.
- **FR-NOTE-13**: On conflict, the user MUST be able to compare their unsaved version with the latest
  saved version side by side, and then either load the latest version (discarding theirs after
  confirmation), deliberately keep their version (which is written only when they press Save
  again), or copy their own content.
- **FR-NOTE-14**: A successful save MUST update the note's last-modified time and version.

**Rich text and attachments**

- **FR-EDITOR-01**: The editor MUST support headings, bold, italic, underline, bulleted and numbered
  lists, links, paragraphs, and undo/redo.
- **FR-EDITOR-02**: Note content MUST be stored in a structured document format that preserves
  formatting exactly on reload, together with a plain-text form used for search.
- **FR-EDITOR-03**: Links in notes MUST be restricted to safe schemes (e.g., http, https, mailto)
  and open without giving the destination access to the app.
- **FR-ATTACH-01**: Users MUST be able to attach images and files to notes.
- **FR-ATTACH-02**: Attachment files MUST be stored privately, never publicly accessible.
- **FR-ATTACH-03**: Only the owning user MUST be able to upload, view, download, or delete an
  attachment; any access link issued MUST be short-lived.
- **FR-ATTACH-04**: The system MUST enforce configurable maximum file size and allowed file types,
  verifying actual file content rather than trusting the declared type.
- **FR-ATTACH-05**: Uploads MUST remain pending until the note is saved; failed or abandoned pending
  uploads MUST be cleaned up automatically.
- **FR-ATTACH-06**: The system MUST show upload in-progress, failed (with retry), and complete states.

**Tags, search, and sorting**

- **FR-TAG-01**: Users MUST be able to create, rename, and delete their own tags; tag names MUST be
  unique per user (case-insensitive).
- **FR-TAG-02**: Users MUST be able to assign multiple tags to a note and remove assignments;
  assignment changes are persisted only by an explicit Save of the note. (Creating, renaming
  and deleting tags themselves are separate explicit actions in the tag manager.)
- **FR-TAG-03**: Users MUST be able to filter their notes by tag.
- **FR-TAG-04**: Deleting a tag MUST remove it from all notes without deleting any note.
- **FR-SEARCH-01**: Users MUST be able to search their own notes by title and body text
  (case-insensitive).
- **FR-SORT-01**: Users MUST be able to sort notes by creation date, last-modified date, and title.
- **FR-SORT-02**: Users MUST be able to choose ascending or descending order for each sort field.
- **FR-SORT-03**: The default list order MUST be last-modified, newest first.
- **FR-PIN-01**: Pinned notes MUST appear before unpinned notes; the selected sort order applies
  within each group. Search and tag filters apply to both groups.
- **FR-LIST-01**: Note lists MUST load incrementally (paged) so large collections remain responsive.

**Appearance and responsive behavior**

- **FR-UI-01**: The app MUST provide light and dark themes, defaulting to the device preference and
  remembering the user's choice on that device.
- **FR-UI-02**: The app MUST support desktop, tablet, and mobile browser layouts.
- **FR-UI-03**: The app MUST provide clear loading, empty, success, validation, and error states,
  including: loading notes, no notes yet, no search results, editor saved/pristine, editor
  unsaved, save in progress, save failed with retry, concurrent-modification conflict, upload
  in progress/failed/complete, delete confirmation, authentication expired, and network/service
  failure.
- **FR-UI-04**: All controls MUST be keyboard accessible with accessible labels and visible focus
  states.

**Privacy and isolation (business rules)**

- **FR-SEC-01**: Every note, tag, attachment, and profile MUST belong to exactly one user.
- **FR-SEC-02**: A user MUST only be able to access or change resources they own; knowing or
  guessing another resource's identifier MUST NOT grant access, and denials MUST NOT reveal
  whether the resource exists.
- **FR-SEC-03**: Tags MUST NOT be attachable to another user's notes.
- **FR-SEC-04**: Search, sort, filter, and list results MUST never include another user's records.
- **FR-SEC-05**: Note content, passwords, access credentials, and file contents MUST NOT appear in
  system logs.
- **FR-SEC-06**: Repeated failed sign-in and password-reset attempts MUST be rate limited.

### Key Entities *(include if feature involves data)*

- **User account**: An identity managed by the identity provider (email, sign-in methods, verification
  status). Owns everything below.
- **Profile**: One per user; display name, optional avatar image reference, registered email (read-only
  view). Created on first sign-in.
- **Note**: Owned by one user; title, structured rich-text content, plain-text form for search,
  pinned flag, optional color, version number, created and last-modified timestamps.
- **Tag**: Owned by one user; name unique per user (case-insensitive). Many-to-many with that user's
  notes.
- **Note–Tag assignment**: Links one note to one tag of the same owner.
- **Attachment**: Owned by one user and belongs to one note; original filename (sanitized), type,
  size, status (staged until the note is saved, then attached), created timestamp, reference to
  the privately stored file.
- **Cleanup task**: A record of stored files (from deleted notes, discarded uploads, removed avatars,
  or deleted accounts) awaiting removal; tracks attempts and completion so removal is retried until
  done.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A new user can register, verify, sign in, and save their first note in under 3 minutes.
- **SC-002**: In automated isolation tests, 100% of attempts by one user to read, change, delete,
  search, tag, or download another user's resources are denied.
- **SC-003**: 0 instances in testing where the app shows "saved" for content that was not persisted,
  or where a stale save silently overwrites a newer version.
- **SC-004**: Saving a note shows the confirmed saved state within 2 seconds for 95% of saves under
  normal network conditions.
- **SC-005**: For a user with 1,000 notes, search, filter, and sort results appear within 1 second for
  95% of requests.
- **SC-006**: 100% of deleted notes and attachments are inaccessible immediately after confirmation,
  and their stored files are removed within 24 hours.
- **SC-007**: Abandoned pending uploads are removed within 24 hours.
- **SC-008**: All critical journeys (sign-up/sign-in, create/edit/save, search/filter, attach,
  delete) are completable at phone, tablet, and desktop widths in both themes using only a
  keyboard, with no critical accessibility violations in automated checks.
- **SC-009**: 90% of test users complete create-edit-save-find tasks on their first attempt without
  assistance.

## Assumptions

*Confirmed 2026-12-02 — project owner accepted the defaults below ("pick suitable"); every
numeric limit remains configurable.*

- The approved technology stack and architecture are defined in the constitution; this spec
  describes behavior only.
- Email verification, password strength rules, session lifetime, and account linking between
  Google and email/password follow the identity provider's configuration; minimum password length
  is 8 characters.
- Attachment defaults (configurable): maximum 10 MB per file; allowed types are common images
  (JPEG, PNG, GIF, WebP) and documents (PDF, plain text, Markdown, CSV, Word, Excel, PowerPoint).
  Executable and script files are never allowed. Maximum 20 attachments per note.
- Avatar defaults: images only (JPEG, PNG, WebP), maximum 2 MB.
- Note title limit is 200 characters; tag name limit is 50 characters; maximum note content size is
  1 MB of text.
- Note color palette is a fixed set of about 8 colors plus "no color", legible in both themes.
- A new note is not stored until its first successful Save; discarding a draft leaves nothing behind.
- Conflict handling is detect-and-reject: the user chooses to load the latest version (after
  optionally copying their own text). No automatic merging in the MVP.
- Search matches words or fragments in title and body text, case-insensitively; relevance ranking
  is not required — results follow the selected sort order.
- Abandoned pending uploads are cleaned up after 24 hours; storage cleanup after deletions runs
  automatically and retries until done.
- Account deletion signs the user out immediately and removes all data within 24 hours; it is not
  reversible.
- Users have a modern evergreen browser (current and previous major versions of Chrome, Edge,
  Firefox, Safari) and an internet connection; offline use is not supported.
- Interface language is English only for the MVP; timestamps are shown in the browser's time zone.
- Note content, titles, tags and filenames may be written in **Arabic or mixed Arabic/English**
  (confirmed 2026-12-02). Search matches text as typed (plain matching): a search without Arabic
  diacritics does not match text written with them. Right-to-left text displays correctly in
  the editor and lists.
- Nothing about a note is saved automatically (confirmed 2026-12-02): title, content, pin, color,
  tag assignments and attachment associations are all saved together by Save. A pin or color
  change from another device can therefore cause a save conflict, which the user resolves by
  comparing versions.
- Permanent deletion removes data from the live system; provider backups expire on their own
  retention schedule (stated on the account-deletion screen).
