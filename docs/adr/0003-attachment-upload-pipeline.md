# ADR-0003: Attachment uploads through the API with a staged → attached lifecycle

- **Status**: Accepted (2026-12-02)
- **Context**: Art. IV.7–8 and V.8 require private buckets, validation of size, type, extension
  and filename, distrust of client MIME types, and a staged lifecycle with cleanup.
  FR-ATTACH-05 requires attachments on unsaved notes.
- **Decision**:
  - Clients upload to `POST /api/v1/attachments`. The API streams the body with a size cap,
    sniffs magic bytes, cross-checks the extension and declared type against an allow-list, and
    sanitizes the name.
  - It then inserts a `staged` row in `app.note_attachments` (expires in 24 h) and stores the
    bytes with the **user's JWT** in bucket `note-attachments` at
    `{user_id}/{id}/{safe_filename}` (ASCII slug; never the original filename).
  - Storage RLS allows inserts only for paths with a matching staged row, so direct browser
    uploads are useless.
  - Note saves carry the full `attachment_ids` set and attach or remove attachments in the
    same transaction.
  - Downloads use 60-second signed URLs, issued after an ownership check.
- **Consequences**:
  - (+) The server-side content check is trustworthy, and no unvetted bytes are ever stored.
  - (−) File bytes pass through the API, which is acceptable at a 10 MiB limit.
- **Alternatives rejected**:
  - Upload intents + direct-to-Storage upload + `complete` verification (owner's backend spec
    §5): reviewed and declined by the owner on 2026-12-02. Unvetted bytes would be stored
    briefly, and it adds a second round trip.
  - Service-key uploads: violates IV.6.
