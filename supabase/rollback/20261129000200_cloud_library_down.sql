drop trigger if exists library_object_fence on storage.objects;
drop function if exists public.guard_library_object();
drop policy if exists library_private_owner_update on storage.objects;
drop policy if exists library_private_owner_insert on storage.objects;
drop policy if exists library_private_owner_read on storage.objects;
-- Objects and immutable blobs are intentionally not deleted by SQL rollback.
-- Remove them separately only through an owner-confirmed Storage operation.
delete from storage.buckets where id = 'private-library';

drop policy if exists library_operations_owner on public.library_operations;
drop policy if exists library_revisions_owner on public.library_revisions;
drop policy if exists library_catalog_owner on public.library_catalog;
drop policy if exists library_consents_owner on public.library_consents;
drop policy if exists library_transcripts_owner on public.library_transcripts;

drop function if exists public.commit_library_operation(uuid,text,text,text,text,text,timestamptz,boolean,uuid);
drop function if exists public.library_safe_relative_path(text);
drop function if exists public.accept_library_consent(text[]);
drop function if exists public.revoke_library_consent(timestamptz);
drop table if exists public.library_transcripts;
drop table if exists public.library_operations;
drop table if exists public.library_revisions;
drop table if exists public.library_catalog;
drop table if exists public.library_consents;
