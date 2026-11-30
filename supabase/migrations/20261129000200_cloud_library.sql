-- Private cloud library (issue #142).
-- Opt-in implementation only. Existing public episodes and listener catalog remain unchanged.
-- Apply to an isolated local Supabase project for testing; do not apply to production from this PR.

create table if not exists public.library_consents (
  user_id uuid primary key references auth.users (id) on delete cascade,
  schema_version integer not null default 1 check (schema_version = 1),
  categories text[] not null,
  accepted_at timestamptz not null,
  revoked_at timestamptz
);

create table if not exists public.library_catalog (
  episode_id text primary key check (episode_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  owner_id uuid not null references auth.users (id) on delete cascade,
  active_revision text not null check (char_length(active_revision) = 64),
  previous_revision text check (char_length(previous_revision) = 64),
  title text not null check (char_length(title) between 1 and 200),
  manifest_sha256 text not null check (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  listener_visible boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.library_catalog
  add column if not exists audio_path text,
  add column if not exists audio_bytes bigint,
  add column if not exists audio_sha256 text,
  add column if not exists duration_sec numeric,
  add column if not exists goal text,
  add column if not exists intent text,
  add column if not exists lesson_number integer,
  add column if not exists current_topic_ids text[] not null default '{}',
  add column if not exists review_topic_ids text[] not null default '{}',
  add column if not exists requested_topic_ids text[] not null default '{}',
  add column if not exists coverage_basis text not null default 'library_immutable_package',
  add column if not exists coverage_verified boolean not null default false,
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists published_at timestamptz;

create table if not exists public.library_revisions (
  episode_id text not null,
  revision text not null check (revision ~ '^[0-9a-f]{64}$'),
  owner_id uuid not null references auth.users (id) on delete cascade,
  package_sha256 text not null check (package_sha256 ~ '^[0-9a-f]{64}$'),
  manifest_sha256 text not null check (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  package_bytes bigint not null check (package_bytes > 0),
  audio_sha256 text not null check (audio_sha256 ~ '^[0-9a-f]{64}$'),
  audio_bytes bigint not null check (audio_bytes > 0),
  committed_at timestamptz not null default now(),
  primary key (episode_id, revision)
);

create table if not exists public.library_operations (
  operation_id uuid primary key,
  episode_id text not null,
  owner_id uuid not null references auth.users (id) on delete cascade,
  expected_revision text not null check (expected_revision ~ '^[0-9a-f]{64}$'),
  expected_catalog_revision text,
  state text not null check (state in ('staged','uploading','uploaded','committing','committed','failed')),
  manifest_sha256 text not null check (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.library_transcripts (
  episode_id text not null,
  revision text not null check (revision ~ '^[0-9a-f]{64}$'),
  owner_id uuid not null references auth.users (id) on delete cascade,
  body text not null,
  body_bytes bigint not null check (body_bytes > 0),
  body_sha256 text not null check (body_sha256 ~ '^[0-9a-f]{64}$'),
  has_sync boolean not null default false,
  primary key (episode_id, revision)
);

alter table public.library_consents enable row level security;
alter table public.library_catalog enable row level security;
alter table public.library_revisions enable row level security;
alter table public.library_operations enable row level security;
alter table public.library_transcripts enable row level security;

revoke all on public.library_consents from anon, authenticated;
revoke all on public.library_catalog from anon, authenticated;
revoke all on public.library_revisions from anon, authenticated;
revoke all on public.library_operations from anon, authenticated;
revoke all on public.library_transcripts from anon, authenticated;

grant select on public.library_consents to authenticated;
grant select on public.library_catalog to authenticated;
grant select on public.library_revisions to authenticated;
grant select on public.library_operations to authenticated;
grant select on public.library_transcripts to authenticated;

create policy library_consents_owner on public.library_consents
  for all to authenticated
  using (user_id = (select auth.uid()) and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())))
  with check (user_id = (select auth.uid()) and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())));

create policy library_catalog_owner on public.library_catalog
  for all to authenticated
  using (owner_id = (select auth.uid()) and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())))
  with check (owner_id = (select auth.uid()) and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())));

create policy library_revisions_owner on public.library_revisions
  for all to authenticated
  using (owner_id = (select auth.uid()) and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())))
  with check (owner_id = (select auth.uid()) and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())));

create policy library_operations_owner on public.library_operations
  for all to authenticated
  using (owner_id = (select auth.uid()) and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())))
  with check (owner_id = (select auth.uid()) and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())));

create policy library_transcripts_owner on public.library_transcripts
  for select to authenticated
  using (owner_id = (select auth.uid()) and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())));

create or replace function public.accept_library_consent(p_categories text[])
returns table(schema_version integer, accepted_at timestamptz)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_owner uuid := auth.uid();
  v_at timestamptz := now();
begin
  if v_owner is null or not exists (select 1 from public.app_owner o where o.user_id = v_owner) then
    raise exception 'LIBRARY_OWNER_REQUIRED' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_owner::text, 0));
  if p_categories is null
    or p_categories <> array[
      'private_episode_audio','source_text_and_images',
      'generation_script_sync_and_metadata','study_context_and_source_settings','diagnostics'
    ]::text[] then
    raise exception 'LIBRARY_CONSENT_CATEGORIES_REQUIRED' using errcode = '22023';
  end if;
  insert into public.library_consents (user_id, schema_version, categories, accepted_at, revoked_at)
  values (v_owner, 1, p_categories, v_at, null)
  on conflict (user_id) do update
  set schema_version = 1, categories = excluded.categories,
      accepted_at = excluded.accepted_at, revoked_at = null;
  return query select 1, v_at;
end;
$$;

revoke all on function public.accept_library_consent(text[]) from public, anon;
grant execute on function public.accept_library_consent(text[]) to authenticated;

create or replace function public.revoke_library_consent()
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_owner uuid := auth.uid();
begin
  if v_owner is null or not exists (select 1 from public.app_owner o where o.user_id = v_owner) then
    raise exception 'LIBRARY_OWNER_REQUIRED' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_owner::text, 0));
  update public.library_consents
  set revoked_at = coalesce(revoked_at, now())
  where user_id = v_owner;
  return true;
end;
$$;

revoke all on function public.revoke_library_consent() from public, anon;
grant execute on function public.revoke_library_consent() to authenticated;

create or replace function public.commit_library_operation(
  p_operation_id uuid,
  p_episode_id text,
  p_expected_revision text,
  p_expected_catalog_revision text,
  p_manifest_sha256 text,
  p_package_sha256 text,
  p_package_bytes bigint,
  p_audio_sha256 text,
  p_audio_bytes bigint,
  p_title text,
  p_sync_body text default null,
  p_sync_sha256 text default null,
  p_duration_sec numeric default null,
  p_goal text default null,
  p_intent text default null,
  p_lesson_number integer default null,
  p_current_topic_ids text[] default '{}',
  p_review_topic_ids text[] default '{}',
  p_requested_topic_ids text[] default '{}'
) returns table(operation_id uuid, state text, receipt_manifest_sha256 text)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_owner uuid := auth.uid();
  v_existing public.library_operations%rowtype;
  v_catalog public.library_catalog%rowtype;
  v_previous text;
  v_prefix text := v_owner::text || '/' || p_episode_id || '/' || p_expected_revision || '/';
begin
  if v_owner is null or not exists (select 1 from public.app_owner o where o.user_id = v_owner) then
    raise exception 'LIBRARY_OWNER_REQUIRED' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_owner::text, 0));
  perform pg_advisory_xact_lock(hashtextextended(p_episode_id, 0));
  if not exists (
    select 1 from public.library_consents c
    where c.user_id = v_owner
      and c.schema_version = 1
      and c.revoked_at is null
      and c.categories @> array[
        'private_episode_audio','source_text_and_images',
        'generation_script_sync_and_metadata','study_context_and_source_settings','diagnostics'
      ]::text[]
  ) then
    raise exception 'LIBRARY_CONSENT_REQUIRED' using errcode = '42501';
  end if;

  select * into v_existing
  from public.library_operations o
  where o.operation_id = p_operation_id and o.owner_id = v_owner
  for update;

  if found then
    if v_existing.episode_id is distinct from p_episode_id
      or v_existing.expected_revision is distinct from p_expected_revision
      or v_existing.expected_catalog_revision is distinct from p_expected_catalog_revision
      or v_existing.manifest_sha256 is distinct from p_manifest_sha256 then
      raise exception 'LIBRARY_OPERATION_CONFLICT' using errcode = '40001';
    end if;
    if v_existing.state = 'committed' then
      return query select v_existing.operation_id, v_existing.state, v_existing.manifest_sha256;
      return;
    end if;
  end if;

  select * into v_catalog
  from public.library_catalog c
  where c.episode_id = p_episode_id and c.owner_id = v_owner
  for update;

  if found then
    if p_expected_catalog_revision is null or v_catalog.active_revision <> p_expected_catalog_revision then
      raise exception 'LIBRARY_CATALOG_STALE' using errcode = '40001';
    end if;
    v_previous := v_catalog.active_revision;
  elsif p_expected_catalog_revision is not null then
    raise exception 'LIBRARY_CATALOG_STALE' using errcode = '40001';
  end if;

  -- Storage metadata can confirm presence and size, not the digest of the bytes.
  -- The uploader independently downloads each immutable object and verifies SHA-256.
  if not exists (
    select from storage.objects s where s.bucket_id = 'private-library'
      and s.name = v_prefix || 'audio.mp3' and (s.metadata->>'size')::bigint = p_audio_bytes
  ) or not exists (
    select from storage.objects s where s.bucket_id = 'private-library'
      and s.name = v_prefix || 'manifest.json' and (s.metadata->>'size')::bigint > 0
  ) or (p_sync_body is not null and not exists (
    select from storage.objects s where s.bucket_id = 'private-library'
      and s.name = v_prefix || 'transcript.json' and (s.metadata->>'size')::bigint = octet_length(p_sync_body)
      and encode(sha256(convert_to(p_sync_body, 'UTF8')), 'hex') = p_sync_sha256
  )) or (select sum((s.metadata->>'size')::bigint) from storage.objects s
      where s.bucket_id = 'private-library' and starts_with(s.name, v_prefix)) is distinct from p_package_bytes then
    raise exception 'LIBRARY_STORAGE_MISMATCH' using errcode = '23514';
  end if;

  insert into public.library_operations (
    operation_id, episode_id, owner_id, expected_revision,
    expected_catalog_revision, state, manifest_sha256
  ) values (
    p_operation_id, p_episode_id, v_owner, p_expected_revision,
    p_expected_catalog_revision, 'committing', p_manifest_sha256
  )
  on conflict on constraint library_operations_pkey do update
  set state = 'committing', updated_at = now()
  where public.library_operations.owner_id = v_owner;
  if not found then
    raise exception 'LIBRARY_OPERATION_CONFLICT' using errcode = '40001';
  end if;

  insert into public.library_revisions (
    episode_id, revision, owner_id, package_sha256, manifest_sha256,
    package_bytes, audio_sha256, audio_bytes
  ) values (
    p_episode_id, p_expected_revision, v_owner, p_package_sha256,
    p_manifest_sha256, p_package_bytes, p_audio_sha256, p_audio_bytes
  )
  on conflict (episode_id, revision) do nothing;
  if exists (
    select 1 from public.library_revisions r
    where r.episode_id = p_episode_id
      and r.revision = p_expected_revision
      and (r.owner_id <> v_owner
        or r.package_sha256 <> p_package_sha256
        or r.manifest_sha256 <> p_manifest_sha256
        or r.package_bytes <> p_package_bytes
        or r.audio_sha256 <> p_audio_sha256
        or r.audio_bytes <> p_audio_bytes)
  ) then
    raise exception 'LIBRARY_REVISION_CONFLICT' using errcode = '40001';
  end if;

  insert into public.library_catalog (
    episode_id, owner_id, active_revision, previous_revision,
    title, manifest_sha256, listener_visible,
    audio_path, audio_bytes, audio_sha256, published_at,
    duration_sec, goal, intent, lesson_number,
    current_topic_ids, review_topic_ids, requested_topic_ids
  ) values (
    p_episode_id, v_owner, p_expected_revision, v_previous,
    p_title, p_manifest_sha256, true,
    v_owner::text || '/' || p_episode_id || '/' || p_expected_revision || '/audio.mp3',
    p_audio_bytes, p_audio_sha256, now(),
    p_duration_sec, p_goal, p_intent, p_lesson_number,
    p_current_topic_ids, p_review_topic_ids, p_requested_topic_ids
  )
  on conflict (episode_id) do update
  set active_revision = p_expected_revision,
      previous_revision = coalesce(v_previous, public.library_catalog.previous_revision),
      title = excluded.title,
      manifest_sha256 = excluded.manifest_sha256,
      listener_visible = true,
      audio_path = excluded.audio_path,
      audio_bytes = excluded.audio_bytes,
      audio_sha256 = excluded.audio_sha256,
      published_at = coalesce(public.library_catalog.published_at, now()),
      duration_sec = excluded.duration_sec,
      goal = excluded.goal,
      intent = excluded.intent,
      lesson_number = excluded.lesson_number,
      current_topic_ids = excluded.current_topic_ids,
      review_topic_ids = excluded.review_topic_ids,
      requested_topic_ids = excluded.requested_topic_ids,
      updated_at = now()
  where public.library_catalog.owner_id = v_owner;
  if not found then
    raise exception 'LIBRARY_CATALOG_CONFLICT' using errcode = '40001';
  end if;

  if p_sync_body is not null then
    insert into public.library_transcripts (
      episode_id, revision, owner_id, body, body_bytes, body_sha256, has_sync
    ) values (
      p_episode_id, p_expected_revision, v_owner, p_sync_body,
      octet_length(p_sync_body), p_sync_sha256, true
    )
    on conflict (episode_id, revision) do nothing;
    if exists (
      select 1 from public.library_transcripts t
      where t.episode_id = p_episode_id
        and t.revision = p_expected_revision
        and (t.owner_id <> v_owner
          or t.body <> p_sync_body
          or t.body_sha256 <> p_sync_sha256
          or t.body_bytes <> octet_length(p_sync_body))
    ) then
      raise exception 'LIBRARY_TRANSCRIPT_CONFLICT' using errcode = '40001';
    end if;
  end if;

  update public.library_operations as o
  set state = 'committed', updated_at = now()
  where o.operation_id = p_operation_id and o.owner_id = v_owner;

  return query
  select p_operation_id, 'committed'::text, p_manifest_sha256;
end;
$$;

revoke all on function public.commit_library_operation(uuid,text,text,text,text,text,bigint,text,bigint,text,text,text,numeric,text,text,integer,text[],text[],text[]) from public, anon;
grant execute on function public.commit_library_operation(uuid,text,text,text,text,text,bigint,text,bigint,text,text,text,numeric,text,text,integer,text[],text[],text[]) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('private-library', 'private-library', false, 52428800, array['audio/mpeg','application/json','text/plain','image/png','image/jpeg','image/webp','application/octet-stream'])
on conflict (id) do update set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy library_private_owner_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'private-library'
    and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid()))
    and name like ((select auth.uid())::text || '/%')
  );

create policy library_private_owner_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'private-library'
    and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid()))
    and name like ((select auth.uid())::text || '/%')
    and exists (
      select 1 from public.library_consents c
      where c.user_id = (select auth.uid())
        and c.schema_version = 1
        and c.revoked_at is null
        and c.categories @> array[
          'private_episode_audio','source_text_and_images',
          'generation_script_sync_and_metadata','study_context_and_source_settings','diagnostics'
        ]::text[]
    )
  );
