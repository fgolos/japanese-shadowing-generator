# Private listening: Supabase proof of concept (issue #41, stage 2b)

A small, reviewable security and audio-streaming proof. It is **not** the iPhone app and it holds **no real
episodes**: only one synthetic test tone. Design and reasoning live in
[docs/CLOUD_LISTENING_PLAN.md](../docs/CLOUD_LISTENING_PLAN.md); this file is the runbook.

## What is here, and what needs your Supabase session

| Part | Where | Status |
| --- | --- | --- |
| SQL migrations (catalog, owner-only RLS, private bucket policies) | [migrations/](migrations) | Written, reviewed, **tested on a real PostgreSQL**, **not applied anywhere** |
| Rollback SQL | [rollback/](rollback) | Written and tested (apply, roll back, re-apply) |
| Static test page (login, private catalog, signed audio) | [../cloud-poc/](../cloud-poc) | Written, tested in jsdom against a local mock |
| Owner-run security and Range checks | `npm run cloud-poc -- verify` | Written, tested against a local mock **including leaky variants** |
| Owner password recovery (`reset-password.html`) | [section below](#forgot-the-owner-password-recovery-without-touching-the-account) | Written, tested in jsdom against a local mock. Real e-mail not sent |
| A real Supabase project | your account | **Not created. Needs you** (steps 1 to 6 below) |
| Any check against a real project | | **Not run.** Nothing in the repository has contacted Supabase |

Everything in the left column that is "tested" is offline. Whether the real service behaves like the documented
HTTP API the checks assume (headers, status codes, CDN behaviour) is exactly what step 7 settles.

## What the migrations do

- `public.app_owner`: exactly one row, the owner's user id, inserted by you from the SQL editor. No API role can write it.
- `public.episodes`: the catalog, one flattened manifest entry per episode (only allow-listed listener metadata).
  Constraints tie `audio_path` to `episodes/<id>/<revision>.mp3` and `revision` to the start of `audio_sha256`.
- Private bucket `listening-audio` (`public = false`, MP3 only, 50 MB limit).
- RLS is on for every table; `anon` has **no** privileges and no policy; every policy is `to authenticated` and requires
  the caller to be the owner. Default is deny.
- `20261120000100_private_catalog.sql` is the **read** side. `20261120000200_owner_write.sql` lets the owner's own session
  insert and delete episodes and objects (needed to seed the test tone and for the stage 2c uploader without a
  service-role key). Objects can be added or removed, never overwritten. If you prefer a read-only phone session, skip it and
  seed through the SQL editor.

## Prerequisites

- Node and `npm install` done; `ffmpeg` on PATH (used once to make a plain 440 Hz test tone, no personal audio).
- A Supabase account. The free plan is enough; nothing here needs a paid feature.
- Only values for **your own disposable test project**. Never the secret key, the service-role key, the database
  password or any Azure key. The page and the scripts refuse a secret key on sight.

## Owner setup (once)

1. **Create the project.** Dashboard > New project, Free plan, an **EU region**. Note the project URL
   (`https://<ref>.supabase.co`). Do not enable anything paid.
2. **Disable public sign-up.** Authentication > Sign In / Providers > turn off **Allow new users to sign up**
   ([documented here](https://supabase.com/docs/guides/auth/general-configuration)). Leave anonymous sign-ins off.
3. **Create two users** (Authentication > Users > Add user > Create new user, tick auto-confirm):
   your **owner** account, and a throw-away **stranger** (for example `stranger@example.com`) with its own random password.
   The stranger exists only to prove that a signed-in non-owner sees nothing. Choose passwords in the dashboard, not in chat.
4. **Apply the migrations.** SQL Editor > New query > paste and run, in this order:
   1. [migrations/20261120000100_private_catalog.sql](migrations/20261120000100_private_catalog.sql)
   2. [migrations/20261120000200_owner_write.sql](migrations/20261120000200_owner_write.sql)
   3. Then mark yourself as the owner (replace the address; it must report `INSERT 0 1`):

      ```sql
      insert into public.app_owner (user_id)
      select id from auth.users where email = 'YOUR-OWNER-EMAIL';
      ```
5. **Copy the publishable key** (Connect dialog, or Project Settings > API Keys): the one that starts with
   `sb_publishable_`. Not the secret key. It is designed to be public; RLS is what protects the data
   ([key types](https://supabase.com/docs/guides/getting-started/api-keys)).
6. **Check the dashboard once:** Authentication > Sign In / Providers shows sign-up **off**; Storage shows `listening-audio`
   as **Private**; Database > Tables shows RLS **enabled** on `app_owner` and `episodes`.

## Verify against the real project (Windows PowerShell, run from the repository root)

Set the connection values for **this window only**. Passwords are read without echo and are never written to a file.

```powershell
$env:SUPABASE_URL = "https://<your-ref>.supabase.co"
$env:SUPABASE_PUBLISHABLE_KEY = "sb_publishable_..."
$env:CLOUD_POC_OWNER_EMAIL = "<owner email>"
$env:CLOUD_POC_STRANGER_EMAIL = "stranger@example.com"
$p = Read-Host "Owner password" -AsSecureString;    $env:CLOUD_POC_OWNER_PASSWORD    = [System.Net.NetworkCredential]::new("", $p).Password
$p = Read-Host "Stranger password" -AsSecureString; $env:CLOUD_POC_STRANGER_PASSWORD = [System.Net.NetworkCredential]::new("", $p).Password

npm run cloud-poc -- seed      # uploads the synthetic tone and its catalog row, as the OWNER
npm run cloud-poc -- verify    # about 10 seconds: includes the signed-URL expiry wait
```

`verify` prints one `PASS`, `FAIL` or `INFO` line per check and exits with 1 if anything failed. It proves, over HTTPS, with
the publishable key only:

| Claim | Checks |
| --- | --- |
| Sign-up is closed (only the documented `signup_disabled` answer counts; a rate limit is reported as inconclusive); a wrong password gets no session | `signup-disabled`, `wrong-password` |
| An **anonymous** client reads no catalog row, no owner row, no unsigned object (plain, `authenticated` and `public` routes), lists nothing, gets no signed URL, and cannot write (insert or update a catalog row, insert an owner row, upload an object; a constraint error does not count as a refusal) | `anonymous-*` |
| A **signed-in stranger** gets the same nothing | `stranger-*` |
| The owner's session can read the object **unsigned** (so the refusals above are real, not a broken setup) | `owner-unsigned-object` |
| A signed URL (no session header at all) returns `200` for the whole file and `206` with an exact `Content-Range` for `bytes=0-99`, `100-199` and a suffix range | `signed-url-full`, `range-start`, `range-middle`, `range-suffix` |
| A tampered token, or the token reused for another object, is refused | `signed-url-tampered` |
| A short-lived signed URL stops working: a never-used URL must be refused after expiry | `signed-url-expiry` |
| Sign-out ends the refresh token | `logout-revokes-refresh` |

Two `INFO` lines are expected observations, not failures: a URL that was already fetched may still be served by the CDN
after expiry (`signed-url-expiry-after-use`), and the short-lived access token stays valid until it expires after sign-out
(`logout-access-token`). Both are documented limits of bearer URLs and stateless tokens; see the plan.

Set `$env:CLOUD_POC_EXPIRY_SECONDS = "10"` for a more generous expiry window on a slow connection.

### Try the page itself

```powershell
Copy-Item cloud-poc\config.example.js cloud-poc\config.js   # then edit: your project URL and publishable key
npm run cloud-poc -- serve                                    # http://127.0.0.1:5174/
```

Sign in as the owner: the catalog lists the test tone; **Слушать** plays it through a freshly signed URL. Sign in as the
stranger: the list stays empty. `config.js` is git-ignored. To test on the iPhone, deploy the page (below) and open it there:
seeking exercises Range, and the lock screen and Bluetooth behaviour belong to stage 2d.

### Deploy the static page (optional, your decision, nothing here deploys automatically)

[Vercel Hobby](https://vercel.com/docs/plans/hobby) is free for personal, non-commercial use. From a PowerShell window:

```powershell
cd cloud-poc
vercel deploy          # a preview deployment; the CLI uploads this folder, including your local config.js
```

The CLI deploy does not consult `.gitignore`, so your local `config.js` is uploaded (a Git-connected deploy would not
contain it). [.vercelignore](../cloud-poc/.vercelignore) keeps stray files out. After deploying, open `/config.js` once to
confirm it holds only the URL and the publishable key. [vercel.json](../cloud-poc/vercel.json) sends a strict
Content-Security-Policy (`default-src 'none'`, scripts only from the page itself, connections and media only to
`https://*.supabase.co`), `no-store`, `noindex` and `frame-ancestors 'none'`. Tighten `*.supabase.co` to your exact host if
you like.

## Forgot the owner password: recovery without touching the account

Use this when the owner's Auth user exists but the password is unknown. It uses only Supabase's official e-mail recovery
([password reset](https://supabase.com/docs/guides/auth/passwords), [redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls))
and the publishable key. It never edits `auth.users` in SQL, never recreates the user, never enables sign-up and needs no
secret or service-role key, so **the user's UUID, and with it the `public.app_owner` row, stay exactly as they are**.

**How it works.** You press a button on the test page; Supabase e-mails a one-time link; opening it makes Supabase Auth verify the
token and send the browser to `reset-password.html` with a short-lived recovery session in the URL *fragment*. The page copies
it into a variable and removes it from the address bar immediately, asks Supabase Auth to confirm it, shows two password fields,
changes the password with the authenticated `PUT /auth/v1/user` call, then ends **all** of the account's sessions (global
sign-out) and drops the token. The token is never stored, logged, shown or put in a request URL.

### Dashboard steps (once, before the first request)

1. Open the project, then **Authentication > URL Configuration > Redirect URLs > Add URL**, and add this **exact** address (no
   wildcard), then **Save**:

   ```text
   http://127.0.0.1:5174/reset-password.html
   ```

   Supabase only honours a redirect that is on this list. If it is missing, the e-mail link silently falls back to the
   **Site URL** (by default `http://localhost:3000`) and puts the recovery session in the address there. If a link ever opens
   somewhere other than `127.0.0.1:5174`, close the tab and do not use that link; fix the list and request a new e-mail.
2. Leave **Authentication > Sign In / Providers > Allow new users to sign up** **off**. Nothing in this flow needs it.
3. E-mail delivery: the project's built-in e-mail service is limited to
   [2 e-mails per hour](https://supabase.com/docs/guides/auth/rate-limits) and is meant for testing, so it may also restrict
   recipients. If nothing arrives, check the spam folder and **Authentication > Emails**; if the page says delivery is
   unavailable or rate-limited, wait an hour or configure custom SMTP. Do not retry in a loop.
4. Optional: before you start, note the owner's **User UID** shown in **Authentication > Users** (click the user), so you can
   compare it afterwards. Nothing in this flow needs SQL.

### Windows PowerShell and browser steps

```powershell
cd <path to this repository>
if (-not (Test-Path cloud-poc\config.js)) { Copy-Item cloud-poc\config.example.js cloud-poc\config.js }   # then edit it: project URL and publishable key
npm run cloud-poc -- serve        # http://127.0.0.1:5174/  (keep this window open)
```

1. In **the same browser** open <http://127.0.0.1:5174/>, press **Забыли пароль?**, type the owner's e-mail address and press
   **Отправить письмо для восстановления**. Nothing is sent before this click. You see "письмо отправлено" whether or not the
   address has an account (Supabase does not reveal that).
2. Open the e-mail and click the link **once**. Do not paste it anywhere else. The address bar shows
   `http://127.0.0.1:5174/reset-password.html` with nothing after it.
3. Type the new password twice (12 or more characters, at most 72 bytes) and press **Сменить пароль**. The page says the password
   was changed and the temporary session was closed.
4. Press **Перейти ко входу** and sign in with the new password. The catalog shows the owner's episodes (if any), which proves
   it is the same owner. **Authentication > Users** shows the same User UID as before (recovery changes the password of the existing user; it never creates one).
5. Continue with the checks above (`npm run cloud-poc -- seed`, `verify`), entering the new password through `Read-Host`
   as shown there.
6. Optional tidy-up: remove the Redirect URL from the dashboard when you no longer need recovery.

If the page says the link is invalid or expired, it was already used, too old, copied incompletely or from another project:
request a new e-mail. If you did not request an e-mail, ignore it. If a recovery e-mail or link may have been seen by someone
else, request a fresh one and complete it; that ends every earlier session.

What the offline tests cover is in `tests/generation/cloud-poc-recovery.test.js` (against a mock of Supabase Auth). **Not yet
verified against the real service:** that your project's e-mail template still uses `{{ .ConfirmationURL }}` (the default, which
produces the fragment this page reads), the real e-mail delivery and rate limits, and the password rules (Supabase's minimum
length and leaked-password checks) as configured for your project.
## Offline tests (no Supabase, no network)

```powershell
npm run check:mojibake
npm test
npm run test:eval
```

The Supabase tests are in `tests/generation/`:

- `supabase-policies.test.js`: static review rules (every policy `to authenticated` and owner-gated, RLS on every table, no
  default grants for `anon`, private bucket, rollback drops exactly what the migrations create) **and**, when PostgreSQL
  binaries are found, the real row-level security on a throw-away local cluster for anonymous callers, a stranger and the
  owner, plus rollback and re-apply. It looks in `PG_BIN`, `C:\Program Files\PostgreSQL\*\bin` and `/usr/lib/postgresql/*/bin`;
  it **skips** if none has `initdb`, `pg_ctl` and `psql`. A stand-in for the Supabase roles and storage tables lives in
  `supabase/tests/supabase-shim.sql` and is never applied to a real project.
- `cloud-poc-checks.test.js`: the owner-run checks against a local mock of the Supabase HTTP API. The honest mock passes
  every check; each deliberately leaky variant (open catalog, public bucket, anonymous or stranger signing, open sign-up,
  no Range support, wrong `Content-Range`, no expiry, logout that keeps the refresh token) fails the check built to catch it.
  Also the command line and the local page server.
- `cloud-poc-client.test.js`: the tiny client and the page in jsdom, plus static rules (no key or connection string, no inline
  script, no unsafe DOM calls, strict CSP, `config.js` ignored).

## Roll back and clean up

Order matters, and storage objects must be removed through the Storage API or dashboard, **not SQL** (SQL deletion
[orphans the files](https://supabase.com/docs/guides/storage/management/delete-objects)).

1. `npm run cloud-poc -- cleanup` removes the synthetic object and row (as the owner).
2. SQL Editor: run [rollback/20261120000200_owner_write_down.sql](rollback/20261120000200_owner_write_down.sql).
3. Dashboard > Storage > `listening-audio`: select all > Delete, then delete the bucket.
4. SQL Editor: run [rollback/20261120000100_private_catalog_down.sql](rollback/20261120000100_private_catalog_down.sql).
5. Authentication > Users: delete the throw-away stranger.
6. Optional: `vercel remove <deployment>`, or delete the Supabase project entirely (Project Settings > General).

Rolling back step 2 alone is a safe way to make the phone session read-only again.

### If a signed URL or a password leaks

Individual signed URLs cannot be revoked. Deleting, moving or renaming the underlying object invalidates that object's
URLs; rotating the project's storage URL signing key and then revoking the previous key invalidates **all** signed URLs
(a copy already in the CDN cache may be served until purged). Then change the owner password and sign out other sessions.
Details are in the plan.

## Record of security settings (fill in after setup; no secrets)

| Setting | Expected | Where | Seen on | Result |
| --- | --- | --- | --- | --- |
| Region | EU | Project Settings > General | | |
| Plan | Free | Billing | | |
| Allow new users to sign up | off | Authentication > Sign In / Providers | | |
| Anonymous sign-ins | off | Authentication > Sign In / Providers | | |
| Users | owner + throw-away stranger only | Authentication > Users | | |
| RLS | enabled on `app_owner`, `episodes` | Database > Tables | | |
| Bucket `listening-audio` | private, MP3 only, 50 MB | Storage | | |
| `npm run cloud-poc -- verify` | all PASS | this repository | | |

Free-plan limits and the pause policy are recorded, with sources and dates, in the plan.
