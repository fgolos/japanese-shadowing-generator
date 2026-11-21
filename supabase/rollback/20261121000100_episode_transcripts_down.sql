-- Undo 20261121000100_episode_transcripts.sql. Deletes every published transcript (the audio and the catalog are
-- untouched); republish from the PC to put the text back. Safe to run on its own.
drop policy if exists episode_transcripts_owner_delete on public.episode_transcripts;
drop policy if exists episode_transcripts_owner_update on public.episode_transcripts;
drop policy if exists episode_transcripts_owner_insert on public.episode_transcripts;
drop policy if exists episode_transcripts_owner_read on public.episode_transcripts;
drop table if exists public.episode_transcripts;
