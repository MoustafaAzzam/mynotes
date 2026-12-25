-- US5 review fixes (T122).
--
-- 1. Users may no longer delete objects in `note-attachments`. With a delete policy, a user
--    could delete the file the API had checked and, while its row was still staged, upload
--    unchecked bytes to the same path directly (the insert policy allows staged paths). No
--    feature deletes as the user: files go only through app.storage_cleanup_jobs, drained
--    with the service key.
-- 2. The display-name rule now lists exactly what the API removes (C0/C1 controls, U+2028/9)
--    instead of the locale-dependent [:cntrl:] class, so a name the API accepts is never
--    refused here.

drop policy if exists note_attachments_objects_delete_own on storage.objects;

-- Names stored before this rule (U+2028/9 were kept by the API, and C1 controls passed
-- [:cntrl:] under some locales) are cleaned first, or adding the rule would fail.
update app.note_attachments
  set original_filename = coalesce(
    nullif(regexp_replace(original_filename, '[/\\\x01-\x1f\x7f-\x9f\u2028\u2029]', '', 'g'), ''), 'file')
  where original_filename ~ '[/\\\x01-\x1f\x7f-\x9f\u2028\u2029]';

alter table app.note_attachments drop constraint note_attachments_filename_chk;
alter table app.note_attachments add constraint note_attachments_filename_chk
  check (octet_length(original_filename) between 1 and 255
         and original_filename !~ '[/\\\x01-\x1f\x7f-\x9f\u2028\u2029]');
