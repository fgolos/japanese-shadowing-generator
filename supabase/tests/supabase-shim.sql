-- TEST ONLY. A minimal stand-in for the parts of a Supabase project that the migrations touch, so
-- the RLS policies can be exercised on a throw-away local PostgreSQL. It is never applied to a
-- real project (a real project already has all of this).
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;

create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text unique);

-- Supabase's auth.uid() reads the verified JWT's subject; the tests set it per request.
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

create schema storage;
create table storage.buckets (
  id text primary key,
  name text not null unique,
  public boolean not null default false,
  file_size_limit bigint,
  allowed_mime_types text[]
);
create table storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets (id),
  name text,
  owner uuid,
  metadata jsonb
);
-- As in a real project: RLS on, no policies, so storage is denied until a migration says otherwise.
alter table storage.objects enable row level security;

grant usage on schema public, auth, storage to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
grant all on all tables in schema storage to anon, authenticated, service_role;
-- The default that makes "revoke first" in the migrations meaningful.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
