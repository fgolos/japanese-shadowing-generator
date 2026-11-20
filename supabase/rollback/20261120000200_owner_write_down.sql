-- Undo 20261120000200_owner_write.sql. Safe to run on its own.
drop policy if exists listening_audio_owner_delete on storage.objects;
drop policy if exists listening_audio_owner_insert on storage.objects;
drop policy if exists episodes_owner_delete on public.episodes;
drop policy if exists episodes_owner_update on public.episodes;
drop policy if exists episodes_owner_insert on public.episodes;
revoke insert, update, delete on public.episodes from authenticated;
