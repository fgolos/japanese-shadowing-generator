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
  switch_id uuid not null,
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
  expected_switch_id uuid,
  operation_id uuid primary key,
  episode_id text not null,
  owner_id uuid not null references auth.users (id) on delete cascade,
  expected_revision text not null check (expected_revision ~ '^[0-9a-f]{64}$'),
  expected_catalog_revision text,
  is_rollback boolean not null default false,
  consent_accepted_at timestamptz not null,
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
  v_at timestamptz;
begin
  if v_owner is null or not exists (select 1 from public.app_owner o where o.user_id = v_owner) then
    raise exception 'LIBRARY_OWNER_REQUIRED' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_owner::text, 0));
  v_at := clock_timestamp();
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

create or replace function public.revoke_library_consent(p_accepted_at timestamptz)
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
  where user_id = v_owner and accepted_at = p_accepted_at;
  if not found then raise exception 'LIBRARY_CONSENT_CHANGED' using errcode = '40001'; end if;
  return true;
end;
$$;

revoke all on function public.revoke_library_consent(timestamptz) from public, anon;
grant execute on function public.revoke_library_consent(timestamptz) to authenticated;

create or replace function public.library_safe_relative_path(p text)
returns boolean language sql immutable strict set search_path = pg_catalog as $$
  select length(p) between 1 and 240 and (
    p in ('audio.mp3','metadata.json','generation-result.json','sync.json','script.txt','settings.json',
          'diagnostics.json','validation-meta.json','manifest.json','study.json','transcript.json','source-inputs/manifest.json')
    or p ~ '^source-inputs/image-[0-9]{3,88}\.(png|jpg|webp)$'
  );
$$;
revoke all on function public.library_safe_relative_path(text) from public, anon;
grant execute on function public.library_safe_relative_path(text) to authenticated;

create or replace function public.commit_library_operation(
  p_operation_id uuid,
  p_episode_id text,
  p_expected_revision text,
  p_expected_catalog_revision text,
  p_manifest_body text,
  p_sync_body text,
  p_accepted_at timestamptz,
  p_rollback boolean default false,
  p_expected_switch_id uuid default null
) returns table(operation_id uuid, state text, receipt_manifest_sha256 text)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_owner uuid := auth.uid();
  m jsonb;
  t jsonb;
  p_manifest_sha256 text := encode(sha256(convert_to(p_manifest_body, 'UTF8')), 'hex');
  p_sync_sha256 text := encode(sha256(convert_to(p_sync_body, 'UTF8')), 'hex');
  p_package_bytes bigint;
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
  if p_episode_id is null or p_episode_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    or p_expected_revision is null or p_expected_revision !~ '^[0-9a-f]{64}$'
    or p_operation_id is null or p_rollback is null then
    raise exception 'LIBRARY_INVALID_REVISION' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.library_consents c
    where c.user_id = v_owner
      and c.schema_version = 1
      and c.accepted_at = p_accepted_at
      and c.revoked_at is null
      and c.categories @> array[
        'private_episode_audio','source_text_and_images',
        'generation_script_sync_and_metadata','study_context_and_source_settings','diagnostics'
      ]::text[]
  ) then
    raise exception 'LIBRARY_CONSENT_REQUIRED' using errcode = '42501';
  end if;

  m := p_manifest_body::jsonb;
  t := p_sync_body::jsonb;
  if (m->'schemaVersion') is distinct from '1'::jsonb or m->>'episodeId' is distinct from p_episode_id
    or m->>'packageRevision' is distinct from p_expected_revision
    or jsonb_typeof(m->'files') is distinct from 'array' or jsonb_array_length(m->'files') not between 2 and 256
    or octet_length(p_manifest_body) > 8388608 then
    raise exception 'LIBRARY_INVALID_MANIFEST' using errcode = '23514';
  end if;
  if t->>'revision' is distinct from p_expected_revision or t->>'lessonId' is distinct from p_episode_id
    or (t->'hasSync') is distinct from 'true'::jsonb or jsonb_typeof(t#>'{sync,instances}') is distinct from 'array'
    or t->>'status' is distinct from 'ok' or t->>'kind' is distinct from 'real'
    or jsonb_typeof(t#>'{sync,durationMs}') is distinct from 'number'
    or (t#>>'{sync,durationMs}')::numeric <= 0
    or not exists (
      select from jsonb_path_query(t, '$.episode.sections[*].steps[*]') step
      join jsonb_path_query(t, '$.sync.instances[*]') timing
        on timing->>'sourceStepId' = step->>'id'
      where nullif(btrim(step->>'text'),'') is not null
        and jsonb_typeof(timing->'startMs') = 'number' and jsonb_typeof(timing->'endMs') = 'number'
        and (timing->>'startMs')::numeric >= 0 and (timing->>'endMs')::numeric > (timing->>'startMs')::numeric
    ) then
    raise exception 'LIBRARY_TRANSCRIPT_REQUIRED' using errcode = '23514';
  end if;

  if not exists (select from jsonb_array_elements(m->'files') f where f->>'relativePath' = 'audio.mp3'
      and f->>'sha256' = m->>'audioSha256' and (f->>'size')::bigint = (m->>'audioSize')::bigint)
    or not exists (select from jsonb_array_elements(m->'files') f where f->>'relativePath' = 'transcript.json'
      and f->>'sha256' = p_sync_sha256 and (f->>'size')::bigint = octet_length(p_sync_body))
    or exists (select from unnest(array['generation-result.json','metadata.json','sync.json','script.txt','settings.json',
      'diagnostics.json','validation-meta.json']) required where not exists (
      select from jsonb_array_elements(m->'files') f where f->>'relativePath'=required and (f->>'size')::bigint > 0))
    or (exists (select from jsonb_array_elements(m->'files') f where f->>'relativePath' like 'source-inputs/image-%')
      and not exists (select from jsonb_array_elements(m->'files') f where f->>'relativePath'='source-inputs/manifest.json'))
    or exists (select from jsonb_array_elements(m->'files') f group by f->>'relativePath' having count(*) > 1)
    or exists (select from jsonb_array_elements(m->'files') f where
      not coalesce(public.library_safe_relative_path(f->>'relativePath'),false) or f->>'relativePath' = 'manifest.json'
      or (f->>'sha256' ~ '^[0-9a-f]{64}$') is not true
      or (f->>'size' ~ '^[0-9]{1,8}$') is not true or (f->>'size')::bigint > 52428800) then
    raise exception 'LIBRARY_INVALID_INVENTORY' using errcode = '23514';
  end if;
  select sum((f->>'size')::bigint) + octet_length(p_manifest_body) into p_package_bytes
    from jsonb_array_elements(m->'files') f;
  if p_package_bytes > 134217728 then
    raise exception 'LIBRARY_PACKAGE_TOO_LARGE' using errcode = '23514';
  end if;
  select * into v_existing
  from public.library_operations o
  where o.operation_id = p_operation_id and o.owner_id = v_owner
  for update;

  if found then
    if v_existing.episode_id is distinct from p_episode_id
      or v_existing.expected_revision is distinct from p_expected_revision
      or v_existing.expected_catalog_revision is distinct from p_expected_catalog_revision
      or v_existing.expected_switch_id is distinct from p_expected_switch_id
      or v_existing.is_rollback is distinct from p_rollback
      or v_existing.consent_accepted_at is distinct from p_accepted_at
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
    if p_expected_catalog_revision is null or v_catalog.active_revision <> p_expected_catalog_revision
      or v_catalog.switch_id is distinct from p_expected_switch_id then
      raise exception 'LIBRARY_CATALOG_STALE' using errcode = '40001';
    end if;
    v_previous := v_catalog.active_revision;
    if p_expected_revision = v_previous
      or (p_rollback and v_catalog.previous_revision is distinct from p_expected_revision) then
      raise exception 'LIBRARY_CATALOG_STALE' using errcode = '40001';
    end if;
  elsif p_expected_catalog_revision is not null or p_expected_switch_id is not null or p_rollback then
    raise exception 'LIBRARY_CATALOG_STALE' using errcode = '40001';
  end if;

  -- Storage metadata can confirm presence and size, not the digest of the bytes.
  -- The uploader independently downloads each immutable object and verifies SHA-256.
  if exists (
    with expected(name, size) as (
      select v_prefix || 'manifest.json', octet_length(p_manifest_body)::bigint
      union all select v_prefix || (f->>'relativePath'), (f->>'size')::bigint from jsonb_array_elements(m->'files') f
    ), actual as (
      select s.name, (s.metadata->>'size')::bigint as size from storage.objects s
      where s.bucket_id = 'private-library' and starts_with(s.name, v_prefix)
    )
    select from expected full outer join actual using (name)
    where expected.name is null or actual.name is null or actual.size is distinct from expected.size
  ) then
    raise exception 'LIBRARY_STORAGE_MISMATCH' using errcode = '23514';
  end if;

  insert into public.library_operations (
    operation_id, episode_id, owner_id, expected_revision,
    expected_catalog_revision, state, manifest_sha256, is_rollback, consent_accepted_at, expected_switch_id
  ) values (
    p_operation_id, p_episode_id, v_owner, p_expected_revision,
    p_expected_catalog_revision, 'committing', p_manifest_sha256, p_rollback, p_accepted_at, p_expected_switch_id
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
    p_episode_id, p_expected_revision, v_owner, m->>'packageSha256',
    p_manifest_sha256, p_package_bytes, m->>'audioSha256', (m->>'audioSize')::bigint
  )
  on conflict (episode_id, revision) do nothing;
  if exists (
    select 1 from public.library_revisions r
    where r.episode_id = p_episode_id
      and r.revision = p_expected_revision
      and (r.owner_id <> v_owner
        or r.package_sha256 <> m->>'packageSha256'
        or r.manifest_sha256 <> p_manifest_sha256
        or r.package_bytes <> p_package_bytes
        or r.audio_sha256 <> m->>'audioSha256'
        or r.audio_bytes <> (m->>'audioSize')::bigint)
  ) then
    raise exception 'LIBRARY_REVISION_CONFLICT' using errcode = '40001';
  end if;

  insert into public.library_catalog (
    switch_id, episode_id, owner_id, active_revision, previous_revision,
    title, manifest_sha256, listener_visible,
    audio_path, audio_bytes, audio_sha256, published_at,
    duration_sec, goal, intent, lesson_number,
    current_topic_ids, review_topic_ids, requested_topic_ids
  ) values (
    p_operation_id, p_episode_id, v_owner, p_expected_revision, v_previous,
    m->>'title', p_manifest_sha256, true,
    v_owner::text || '/' || p_episode_id || '/' || p_expected_revision || '/audio.mp3',
    (m->>'audioSize')::bigint, m->>'audioSha256', now(),
    (m->>'durationSec')::numeric, m->>'goal', m->>'intent', (m->>'lessonNumber')::integer,
    array(select jsonb_array_elements_text(m->'currentTopicIds')),
    array(select jsonb_array_elements_text(m->'reviewTopicIds')),
    array(select jsonb_array_elements_text(m->'requestedTopicIds'))
  )
  on conflict (episode_id) do update
  set switch_id = excluded.switch_id, active_revision = excluded.active_revision,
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

revoke all on function public.commit_library_operation(uuid,text,text,text,text,text,timestamptz,boolean,uuid) from public, anon;
grant execute on function public.commit_library_operation(uuid,text,text,text,text,text,timestamptz,boolean,uuid) to authenticated;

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
    and split_part(name, '/', 2) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    and split_part(name, '/', 3) ~ '^[0-9a-f]{64}$'
    and public.library_safe_relative_path(substring(name from 140))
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

-- Storage performs the final metadata write in a separate transaction from
-- upload authorization. Fence that write against both revocation and commit.
create or replace function public.guard_library_object()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
declare
  owner_text text;
  episode text;
begin
  if tg_op <> 'INSERT' and old.bucket_id = 'private-library' then
    -- Storage may maintain access timestamps; never change object identity,
    -- version or contents after commit.
    if tg_op = 'UPDATE' and (to_jsonb(old) - 'last_accessed_at' - 'updated_at')
      = (to_jsonb(new) - 'last_accessed_at' - 'updated_at') then return new; end if;
    owner_text := split_part(old.name, '/', 1);
    episode := split_part(old.name, '/', 2);
    perform pg_advisory_xact_lock(hashtextextended(owner_text, 0));
    if exists (select from public.library_revisions r where r.episode_id = episode
      and r.owner_id::text = owner_text and r.revision = split_part(old.name, '/', 3)) then
      raise exception 'LIBRARY_REVISION_SEALED' using errcode = '23514';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if new.bucket_id <> 'private-library' then return new; end if;
  owner_text := split_part(new.name, '/', 1);
  episode := split_part(new.name, '/', 2);
  perform pg_advisory_xact_lock(hashtextextended(owner_text, 0));
  if not exists (select from public.library_consents c join public.app_owner o on o.user_id = c.user_id
    where c.user_id::text = owner_text and c.revoked_at is null)
    or episode !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    or split_part(new.name, '/', 3) !~ '^[0-9a-f]{64}$'
    or public.library_safe_relative_path(substring(new.name from 140)) is not true then
    raise exception 'LIBRARY_UPLOAD_NOT_AUTHORIZED' using errcode = '42501';
  end if;
  if exists (select from public.library_revisions r where r.owner_id::text = owner_text
    and r.episode_id = episode and r.revision = split_part(new.name, '/', 3)) then
    raise exception 'LIBRARY_REVISION_SEALED' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_library_object() from public, anon, authenticated;
create trigger library_object_fence before insert or update or delete on storage.objects
  for each row execute function public.guard_library_object();
