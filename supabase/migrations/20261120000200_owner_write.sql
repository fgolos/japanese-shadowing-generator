-- Private listening catalog: the OWNER WRITE side. Lets the signed-in owner (and only the owner)
-- publish and remove episodes with their own session, so the stage 2c uploader and the synthetic
-- seed need no service-role key. Review this file separately from the read side: if you would
-- rather keep the phone session read-only, do not apply it and seed through the SQL editor.
-- Roll back with supabase/rollback/20261120000200_owner_write_down.sql.

grant insert, update, delete on public.episodes to authenticated;

create policy episodes_owner_insert on public.episodes
  for insert to authenticated
  with check (exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())));

create policy episodes_owner_update on public.episodes
  for update to authenticated
  using (exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())))
  with check (exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())));

create policy episodes_owner_delete on public.episodes
  for delete to authenticated
  using (exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())));

-- Objects are immutable (the path carries the content revision), so there is no update policy:
-- an upload may add an object or remove one, never overwrite one.
create policy listening_audio_owner_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'listening-audio'
    and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid()))
  );

create policy listening_audio_owner_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'listening-audio'
    and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid()))
  );
