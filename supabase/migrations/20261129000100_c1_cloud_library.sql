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

alter table public.c1_consents enable row level security;
alter table public.c1_catalog enable row level security;
alter table public.c1_revisions enable row level security;
alter table public.c1_operations enable row level security;

revoke all on public.c1_consents from anon, authenticated;
revoke all on public.c1_catalog from anon, authenticated;
revoke all on public.c1_revisions from anon, authenticated;
revoke all on public.c1_operations from anon, authenticated;

grant select, insert, update, delete on public.c1_consents to authenticated;
grant select, insert, update, delete on public.c1_catalog to authenticated;
grant select, insert, update, delete on public.c1_revisions to authenticated;
grant select, insert, update, delete on public.c1_operations to authenticated;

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
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy c1_private_owner_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'c1-private-library'
    and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid()))
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy c1_private_owner_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'c1-private-library'
    and exists (select 1 from public.app_owner o where o.user_id = (select auth.uid()))
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
