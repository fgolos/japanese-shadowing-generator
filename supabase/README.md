# Private Cloud Library and iPhone listener

This runbook describes the current owner-bound Cloud Library contract.

## Current contract

The Windows Learning App and the iPhone listener use one owner Auth identity. The desktop user explicitly accepts Cloud Library
consent before the app transfers any episode. Consent covers private episode audio, source text and images, generated script,
synchronization and metadata, Study Context and source settings, and diagnostics. The desktop remembers the owner session for
30 days by default, or the user can choose a temporary session.

The library stores immutable episode revisions in the private `private-library` bucket and records their active pointers in
`library_catalog`; matching transcript data is stored in `library_transcripts`. The upload is read back and hash-checked before
the catalog is switched. Interrupted operations can be retried or reconciled. The listener reads the owner's catalog and exact
revision's transcript with its Auth session, and requests a short-lived signed URL for audio. It has no upload controls, but
because the phone and desktop share an Auth identity, its read-only UI is **not API-level authorization isolation**.

Cloud-owned episodes are protected from local edits and deletion. Revoking consent stops future transfers; it does not delete
cloud records. No real Supabase project has been contacted or written to as part of this PR, and no deployment was performed.

## Migrations and owner setup

For a **new disposable project**, create one owner user in Supabase Auth with sign-up disabled, then apply:

1. [`migrations/20261120000100_private_catalog.sql`](migrations/20261120000100_private_catalog.sql) for the `app_owner` record
   and original private-listener foundation.
2. Insert the owner's existing Auth UUID into `public.app_owner` from the SQL editor:

   ```sql
   insert into public.app_owner (user_id)
   select id from auth.users where email = 'YOUR-OWNER-EMAIL';
   ```

3. [`migrations/20261129000200_cloud_library.sql`](migrations/20261129000200_cloud_library.sql) for owner-scoped consent,
   catalog, revisions, operations, transcripts, the commit RPCs and private storage.
4. [`migrations/20261201000100_keep_hidden_revisions.sql`](migrations/20261201000100_keep_hidden_revisions.sql) to prevent
   a hidden revision from becoming listener-visible through a revision switch.

The older `20261120000200_owner_write.sql` and `20261121000100_episode_transcripts.sql` belong to the retired publisher
workflow and are not part of a fresh Cloud Library setup. If they were already applied to a project, do not roll them back or
edit migration history as part of this change; assess that project separately. Never apply migrations to a real project without
explicit authorization.

For the desktop app, configure `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `CLOUD_LIBRARY_OWNER_EMAIL` in the owner's local
environment, with `CLOUD_LIBRARY_ROOT` pointing to its owner-bound runtime outside the repository. Use only a publishable key, never a secret or service-role key. On a first installation only, select a new runtime directory under an existing parent and run `npm run library:setup -- <owner-auth-uuid>`, using the UUID enrolled in `public.app_owner`. The command does not contact Supabase. Sign-in verifies the owner and project before cloud operations. An existing installation uses its existing directory, never a newly initialized replacement. Do not copy passwords or tokens into scripts, browser storage, or chat.

Verify the project configuration in the Supabase dashboard before any separately authorized use:

- sign-up and anonymous sign-in are disabled;
- the Auth user is the owner listed in `public.app_owner`;
- RLS is enabled on `library_consents`, `library_catalog`, `library_revisions`, `library_operations`, and `library_transcripts`;
- `private-library` is private and has the configured 50 MB file limit.

## Local listener and deployment

`listener/config.js` contains only the project URL and publishable key and is git-ignored. For an isolated local preview, copy
`listener/config.example.js`, fill in disposable project settings, then serve the folder on loopback:

```powershell
Copy-Item listener\config.example.js listener\config.js
py -m http.server 5174 --bind 127.0.0.1 --directory listener
```

The listener deploy workflow targets the existing Vercel project. Merging a change under `listener/` to `master` triggers the
production deploy; pull-request previews are off unless explicitly approved in the PR body. Do not deploy from this task.
See [deploy-listener.yml](../.github/workflows/deploy-listener.yml) and [docs/IPHONE_LISTENER.md](../docs/IPHONE_LISTENER.md).

## Owner password recovery

Use the listener's **Забыли пароль?** flow, which uses Supabase's official e-mail recovery and the publishable key. It changes
the password of the existing Auth user; it does not create an account or modify `app_owner`. Configure the exact loopback
redirect `http://127.0.0.1:5174/reset-password.html` in Supabase Auth > URL Configuration > Redirect URLs, serve the listener
as above, and follow the instructions on screen. Supabase may fall back to the configured Site URL when this exact redirect is
missing. The recovery token is read from the URL fragment, removed from the address bar, and kept in memory only. Offline
coverage is in `tests/generation/listener-recovery.test.js`; real e-mail delivery has not been verified by this PR.

## Offline tests

These commands use local tests and synthetic fixtures; they do not contact Supabase or call paid providers:

```powershell
npm run check:mojibake
npm test
npm run test:eval
```

`tests/generation/supabase-policies.test.js` checks SQL policy invariants and, when PostgreSQL binaries are available, runs
RLS against a throw-away local database. `tests/integration/cloud-library-supabase.test.js` exercises Auth, storage and RPC
round trips against an isolated disposable Supabase fixture; it is not permission to use a real or shared project.

## Rollback and data safety

Cloud rollback migrations can remove tables, policies, functions, and stored data. Do not run them against a real project
without a separately reviewed plan and explicit authorization. For local fixtures, preserve the test output and discard only
the named temporary project after confirming it is disposable. Storage objects must be deleted through the Supabase Storage
API, not by deleting storage rows with SQL.

If a signed audio URL or password may have leaked, change the owner password and end the affected Auth sessions. Signed URLs
are bearer credentials and may remain usable until expiry or cache invalidation; never log or share them.
