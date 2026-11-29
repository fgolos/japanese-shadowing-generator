-- C1 private cloud library (issue #142).
-- Opt-in implementation only. Existing public episodes and listener catalog remain unchanged.
-- Apply to an isolated local Supabase project for testing; do not apply to production from this PR.

create table if not exists public.c1_consents (
  user_id uuid primary key references auth.users (id) on delete cascade,
  schema_version integer not null default 1 check (schema_version = 1),
  categories text[] not null,
  accepted_at timestamptz not null,
  revoked_at timestamptz
);

create table if not exists public.c1_catalog (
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

alter table public.c1_catalog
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
  add column if not exists coverage_basis text not null default 'c1_immutable_package',
  add column if not exists coverage_verified boolean not null default false,
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists published_at timestamptz;

create table if not exists public.c1_revisions (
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

create table if not exists public.c1_operations (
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

create table if not exists public.c1_transcripts (
  episode_id text not null,
  revision text not null check (revision ~ '^[0-9a-f]{64}$'),
  owner_id uuid not null references auth.users (id) on delete cascade,
  body text not null,
  body_bytes bigint not null check (body_bytes > 0),
  body_sha256 text not null check (body_sha256 ~ '^[0-9a-f]{64}$'),
  has_sync boolean not null default false,
  primary key (episode_id, revision)
);

alter table public.c1_consents enable row level security;
alter table public.c1_catalog enable row level security;
alter table public.c1_revisions enable row level security;
alter table public.c1_operations enable row level security;
alter table public.c1_transcripts enable row level security;

revoke all on public.c1_consents from anon, authenticated;
revoke all on public.c1_catalog from anon, authenticated;
revoke all on public.c1_revisions from anon, authenticated;
revoke all on public.c1_operations from anon, authenticated;
revoke all on public.c1_transcripts from anon, authenticated;

grant select on public.c1_consents to authenticated;
grant select on public.c1_catalog to authenticated;
grant select on public.c1_revisions to authenticated;
grant select on public.c1_operations to authenticated;
grant select on public.c1_transcripts to authenticated;

create policy c1_consents_owner on public.c1_consents
  for all to authenticated
  using (user_id = (select auth.uid()) and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())))
  with check (user_id = (select auth.uid()) and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())));

create policy c1_catalog_owner on public.c1_catalog
  for all to authenticated
  using (owner_id = (select auth.uid()) and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())))
  with check (owner_id = (select auth.uid()) and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())));

create policy c1_revisions_owner on public.c1_revisions
  for all to authenticated
  using (owner_id = (select auth.uid()) and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())))
  with check (owner_id = (select auth.uid()) and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())));

create policy c1_operations_owner on public.c1_operations
  for all to authenticated
  using (owner_id = (select auth.uid()) and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())))
  with check (owner_id = (select auth.uid()) and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())));

create policy c1_transcripts_owner on public.c1_transcripts
  for select to authenticated
  using (owner_id = (select auth.uid()) and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid())));

create or replace function public.accept_c1_consent(p_categories text[])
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
    raise exception 'C1_OWNER_REQUIRED' using errcode = '42501';
  end if;
  if p_categories is null
    or p_categories <> array[
      'private_episode_audio','source_text_and_images',
      'generation_script_sync_and_metadata','study_context_and_source_settings','diagnostics'
    ]::text[] then
    raise exception 'C1_CONSENT_CATEGORIES_REQUIRED' using errcode = '22023';
  end if;
  insert into public.c1_consents (user_id, schema_version, categories, accepted_at, revoked_at)
  values (v_owner, 1, p_categories, v_at, null)
  on conflict (user_id) do update
  set schema_version = 1, categories = excluded.categories,
      accepted_at = excluded.accepted_at, revoked_at = null;
  return query select 1, v_at;
end;
$$;

revoke all on function public.accept_c1_consent(text[]) from public, anon;
grant execute on function public.accept_c1_consent(text[]) to authenticated;

create or replace function public.revoke_c1_consent()
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_owner uuid := auth.uid();
begin
  if v_owner is null or not exists (select 1 from public.app_owner o where o.user_id = v_owner) then
    raise exception 'C1_OWNER_REQUIRED' using errcode = '42501';
  end if;
  update public.c1_consents
  set revoked_at = coalesce(revoked_at, now())
  where user_id = v_owner;
  return true;
end;
$$;

revoke all on function public.revoke_c1_consent() from public, anon;
grant execute on function public.revoke_c1_consent() to authenticated;

create or replace function public.commit_c1_operation(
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
  p_sync_sha256 text default null
) returns table(operation_id uuid, state text, receipt_manifest_sha256 text)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_owner uuid := auth.uid();
  v_existing public.c1_operations%rowtype;
  v_catalog public.c1_catalog%rowtype;
  v_previous text;
begin
  if v_owner is null or not exists (select 1 from public.app_owner o where o.user_id = v_owner) then
    raise exception 'C1_OWNER_REQUIRED' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.c1_consents c
    where c.user_id = v_owner
      and c.schema_version = 1
      and c.revoked_at is null
      and c.categories @> array[
        'private_episode_audio','source_text_and_images',
        'generation_script_sync_and_metadata','study_context_and_source_settings','diagnostics'
      ]::text[]
  ) then
    raise exception 'C1_CONSENT_REQUIRED' using errcode = '42501';
  end if;

  select * into v_existing
  from public.c1_operations o
  where o.operation_id = p_operation_id and o.owner_id = v_owner;

  if found then
    if v_existing.episode_id <> p_episode_id
      or v_existing.expected_revision <> p_expected_revision
      or v_existing.manifest_sha256 <> p_manifest_sha256 then
      raise exception 'C1_OPERATION_CONFLICT' using errcode = '40001';
    end if;
    if v_existing.state = 'committed' then
      return query select v_existing.operation_id, v_existing.state, v_existing.manifest_sha256;
      return;
    end if;
  end if;

  select * into v_catalog
  from public.c1_catalog c
  where c.episode_id = p_episode_id and c.owner_id = v_owner;

  if found then
    if p_expected_catalog_revision is null or v_catalog.active_revision <> p_expected_catalog_revision then
      raise exception 'C1_CATALOG_STALE' using errcode = '40001';
    end if;
    v_previous := v_catalog.active_revision;
  elsif p_expected_catalog_revision is not null then
    raise exception 'C1_CATALOG_STALE' using errcode = '40001';
  end if;

  insert into public.c1_operations (
    operation_id, episode_id, owner_id, expected_revision,
    expected_catalog_revision, state, manifest_sha256
  ) values (
    p_operation_id, p_episode_id, v_owner, p_expected_revision,
    p_expected_catalog_revision, 'committing', p_manifest_sha256
  )
  on conflict (operation_id) do update
  set state = 'committing', updated_at = now();

  insert into public.c1_revisions (
    episode_id, revision, owner_id, package_sha256, manifest_sha256,
    package_bytes, audio_sha256, audio_bytes
  ) values (
    p_episode_id, p_expected_revision, v_owner, p_package_sha256,
    p_manifest_sha256, p_package_bytes, p_audio_sha256, p_audio_bytes
  )
  on conflict (episode_id, revision) do update
  set package_sha256 = excluded.package_sha256,
      manifest_sha256 = excluded.manifest_sha256,
      package_bytes = excluded.package_bytes,
      audio_sha256 = excluded.audio_sha256,
      audio_bytes = excluded.audio_bytes;

  insert into public.c1_catalog (
    episode_id, owner_id, active_revision, previous_revision,
    title, manifest_sha256, listener_visible,
    audio_path, audio_bytes, audio_sha256, published_at
  ) values (
    p_episode_id, v_owner, p_expected_revision, v_previous,
    p_title, p_manifest_sha256, true,
    v_owner::text || '/' || p_episode_id || '/' || p_expected_revision || '/audio.mp3',
    p_audio_bytes, p_audio_sha256, now()
  )
  on conflict (episode_id) do update
  set active_revision = p_expected_revision,
      previous_revision = coalesce(v_previous, public.c1_catalog.previous_revision),
      title = excluded.title,
      manifest_sha256 = excluded.manifest_sha256,
      listener_visible = true,
      audio_path = excluded.audio_path,
      audio_bytes = excluded.audio_bytes,
      audio_sha256 = excluded.audio_sha256,
      published_at = coalesce(public.c1_catalog.published_at, now()),
      updated_at = now();

  if p_sync_body is not null then
    insert into public.c1_transcripts (
      episode_id, revision, owner_id, body, body_bytes, body_sha256, has_sync
    ) values (
      p_episode_id, p_expected_revision, v_owner, p_sync_body,
      octet_length(p_sync_body), p_sync_sha256, true
    )
    on conflict (episode_id, revision) do update
    set body = excluded.body,
        body_bytes = excluded.body_bytes,
        body_sha256 = excluded.body_sha256,
        has_sync = excluded.has_sync;
  end if;

  update public.c1_operations
  set state = 'committed', updated_at = now()
  where operation_id = p_operation_id and owner_id = v_owner;

  return query
  select p_operation_id, 'committed'::text, p_manifest_sha256;
end;
$$;

revoke all on function public.commit_c1_operation(uuid,text,text,text,text,text,bigint,text,bigint,text,text,text) from public, anon;
grant execute on function public.commit_c1_operation(uuid,text,text,text,text,text,bigint,text,bigint,text,text,text) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('c1-private-library', 'c1-private-library', false, 52428800, array['audio/mpeg','application/json','text/plain','image/png','image/jpeg','image/webp','application/octet-stream'])
on conflict (id) do update set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy c1_private_owner_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'c1-private-library'
    and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid()))
    and name like ((select auth.uid())::text || '/%')
  );

create policy c1_private_owner_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'c1-private-library'
    and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid()))
    and name like ((select auth.uid())::text || '/%')
  );

create policy c1_private_owner_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'c1-private-library'
    and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid()))
    and name like ((select auth.uid())::text || '/%')
  );
