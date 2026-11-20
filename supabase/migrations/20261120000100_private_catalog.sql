-- Private listening catalog: the READ side. Default is deny; nothing here is reachable without a
-- signed-in owner. Apply with the Supabase SQL editor (see supabase/README.md). Roll back with
-- supabase/rollback/20261120000100_private_catalog_down.sql.
--
-- Threat model in one line: the browser holds only the publishable key, so everything it can do
-- is whatever these policies allow for the one signed-in owner, and nothing for anyone else.

-- ---------------------------------------------------------------------------------------------
-- Who is the owner? Exactly one row, inserted by hand from the SQL editor after the owner
-- account exists (the editor runs as a role that bypasses RLS). No API role can write this table.
-- ---------------------------------------------------------------------------------------------
create table public.app_owner (
  user_id   uuid primary key references auth.users (id) on delete cascade,
  singleton boolean not null default true unique check (singleton)
);

alter table public.app_owner enable row level security;

-- Supabase grants new public tables to anon/authenticated by default. Take that away first, so
-- the policies are not the only line of defence.
revoke all on public.app_owner from anon, authenticated;
grant select on public.app_owner to authenticated;

-- A signed-in user may see only their own row. That is what lets the other policies ask "am I the
-- owner?" without a security-definer function: a stranger sees zero rows, so the question fails.
create policy app_owner_read_self on public.app_owner
  for select to authenticated
  using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------------------------
-- The catalog: one row per published episode. Same shape as one manifest entry of the offline
-- publication package (server/publication/publicationPackage.js), flattened. It carries only the
-- allow-listed listener metadata: no source inputs, transcripts, diagnostics or local paths.
-- ---------------------------------------------------------------------------------------------
create table public.episodes (
  id                  text primary key check (id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$'),
  revision            text not null check (revision ~ '^[0-9a-f]{16}$'),
  title               text not null check (char_length(title) between 1 and 200),
  goal                text check (goal in ('speak', 'grammar', 'shadow', 'dialogue')),
  intent              text not null check (char_length(intent) <= 100),
  lesson_number       integer check (lesson_number between 1 and 50),
  current_topic_ids   text[] not null default '{}',
  review_topic_ids    text[] not null default '{}',
  requested_topic_ids text[] not null default '{}',
  coverage_basis      text not null check (char_length(coverage_basis) <= 100),
  coverage_verified   boolean not null default false,
  duration_sec        numeric check (duration_sec > 0),
  created_at          timestamptz not null,
  published_at        timestamptz not null default now(),
  audio_path          text not null unique,
  audio_bytes         bigint not null check (audio_bytes > 0),
  audio_sha256        text not null check (audio_sha256 ~ '^[0-9a-f]{64}$'),
  -- The object path is derived from the id and the content revision, so an object never changes
  -- after upload and a row can never point at somebody else's path.
  constraint episodes_audio_path_matches check (audio_path = 'episodes/' || id || '/' || revision || '.mp3'),
  constraint episodes_revision_matches_hash check (revision = left(audio_sha256, 16))
);

alter table public.episodes enable row level security;

revoke all on public.episodes from anon, authenticated;
grant select on public.episodes to authenticated;

create policy episodes_owner_read on public.episodes
  for select to authenticated
  using (exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())));

-- ---------------------------------------------------------------------------------------------
-- Private Storage bucket. public = false means no unsigned public URL exists for any object. The
-- limits are enforced by Storage itself: MP3 only, 50 MB per object.
-- ---------------------------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('listening-audio', 'listening-audio', false, 52428800, array['audio/mpeg']);

-- storage.objects already has RLS enabled and no policies (deny). Only the owner may read objects
-- of this bucket with their own session. A signed URL is a separate path that does not consult RLS;
-- it is created by the owner's session (see the read policy above), expires, and is never stored.
create policy listening_audio_owner_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'listening-audio'
    and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid()))
  );
