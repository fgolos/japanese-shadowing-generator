-- Private listening: the TEXT of a published episode (issue #62). One row holds the Japanese lines with their
-- furigana markup and the verified timings of exactly one audio revision, so the iPhone can show the text, follow
-- the recording and jump to a line. Apply after 20261120000100 and 20261120000200 (Supabase SQL editor, see
-- supabase/README.md). Roll back with supabase/rollback/20261121000100_episode_transcripts_down.sql.
--
-- Same boundary as the catalog: default deny, only the signed-in owner (public.app_owner) can read or write, no
-- anonymous access, no signed URL (the text is read through the API with the owner's session, never from a link).

create table public.episode_transcripts (
  -- Deleting a catalog row deletes its text with it (the database does it, not the tool).
  episode_id   text not null references public.episodes (id) on delete cascade,
  -- The audio revision (the first 16 hex digits of the MP3's SHA-256) these lines and timings were made for. The
  -- listener asks for the revision of the recording it has loaded, so text from another version is never shown.
  revision     text not null check (revision ~ '^[0-9a-f]{16}$'),
  -- JSON text: lines, furigana markup and timings, whitelisted by the publisher. Stored as text so the hash below is
  -- over the exact bytes the publisher verified.
  body         text not null check (char_length(body) between 2 and 1000000),
  body_bytes   integer not null,
  body_sha256  text not null check (body_sha256 ~ '^[0-9a-f]{64}$'),
  -- True when the body carries timings; without them the text is shown but never followed or jumped to.
  has_sync     boolean not null default false,
  published_at timestamptz not null default now(),
  primary key (episode_id, revision),
  constraint episode_transcripts_bytes_match check (body_bytes = octet_length(body)),
  constraint episode_transcripts_hash_matches check (body_sha256 = encode(sha256(convert_to(body, 'UTF8')), 'hex'))
);

alter table public.episode_transcripts enable row level security;

revoke all on public.episode_transcripts from anon, authenticated;
grant select, insert, update, delete on public.episode_transcripts to authenticated;

create policy episode_transcripts_owner_read on public.episode_transcripts
  for select to authenticated
  using (exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())));

create policy episode_transcripts_owner_insert on public.episode_transcripts
  for insert to authenticated
  with check (exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())));

-- Replacing the text of the SAME recording (a corrected furigana, newly verified timings) needs no new audio.
create policy episode_transcripts_owner_update on public.episode_transcripts
  for update to authenticated
  using (exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())))
  with check (exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())));

create policy episode_transcripts_owner_delete on public.episode_transcripts
  for delete to authenticated
  using (exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())));
