drop policy if exists c1_private_owner_delete on storage.objects;
drop policy if exists c1_private_owner_update on storage.objects;
drop policy if exists c1_private_owner_insert on storage.objects;
drop policy if exists c1_private_owner_read on storage.objects;
-- Objects and immutable blobs are intentionally not deleted by SQL rollback.
-- Remove them separately only through an owner-confirmed Storage operation.
delete from storage.buckets where id = 'c1-private-library';

drop policy if exists c1_operations_owner on public.c1_operations;
drop policy if exists c1_revisions_owner on public.c1_revisions;
drop policy if exists c1_catalog_owner on public.c1_catalog;
drop policy if exists c1_consents_owner on public.c1_consents;
drop policy if exists c1_transcripts_owner on public.c1_transcripts;

drop function if exists public.commit_c1_operation(uuid,text,text,text,text,text,bigint,text,bigint,text,text,text);
drop function if exists public.accept_c1_consent(text[]);
drop function if exists public.revoke_c1_consent();
drop table if exists public.c1_transcripts;
drop table if exists public.c1_operations;
drop table if exists public.c1_revisions;
drop table if exists public.c1_catalog;
drop table if exists public.c1_consents;
