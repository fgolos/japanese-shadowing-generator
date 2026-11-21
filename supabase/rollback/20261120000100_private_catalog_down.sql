-- Undo 20261120000100_private_catalog.sql. Run 20261121000100_episode_transcripts_down.sql (its table points at
-- public.episodes) and 20261120000200_owner_write_down.sql first if those were applied.
--
-- Do NOT delete storage objects or the bucket row with SQL: Supabase documents that this orphans the
-- files instead of removing them. Empty and delete the bucket first in the dashboard (Storage >
-- listening-audio > select all > Delete, then Delete bucket) or with the Storage API. This script
-- then removes everything else.
drop policy if exists listening_audio_owner_read on storage.objects;
drop policy if exists episodes_owner_read on public.episodes;
drop table if exists public.episodes;
drop policy if exists app_owner_read_self on public.app_owner;
drop table if exists public.app_owner;
