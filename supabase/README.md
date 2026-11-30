# Private listening: Supabase runbook (issue #41)

The Supabase project behind the private iPhone listener: migrations, owner setup, deploying the listener and publishing
episodes. Design and reasoning live in [docs/CLOUD_LISTENING_PLAN.md](../docs/CLOUD_LISTENING_PLAN.md); this file is the runbook.

## What is here, and what needs your Supabase session

| Part | Where | Status |
| --- | --- | --- |
| SQL migrations (catalog, owner-only RLS, private bucket policies) | [migrations/](migrations) | Written, reviewed, **tested on a real PostgreSQL**, **not applied anywhere** |
| Episode text: `episode_transcripts` table (issue #62) | [migrations/20261121000100_episode_transcripts.sql](migrations/20261121000100_episode_transcripts.sql) | Written, tested (real PostgreSQL in CI, mock Supabase offline). **Apply it once to the live project before publishing text** ([steps](#episode-text-issue-62)) |
| Rollback SQL | [rollback/](rollback) | Written and tested (apply, roll back, re-apply) |
| The listener page (login, private catalog, signed audio, text) | [../listener/](../listener) | Written, tested in jsdom against a local mock |
| Publisher (`npm run cloud-publish`), stage 2c | [section below](#publishing-approved-episodes-stage-2c-npm-run-cloud-publish) | Written, tested against a local mock with synthetic episodes |
| Publishing from the desktop app (no PowerShell) | [../docs/PUBLISH_TO_IPHONE.md](../docs/PUBLISH_TO_IPHONE.md) | Written, tested offline against the mock; first real use is yours |
| Owner password recovery (`reset-password.html`) | [section below](#forgot-the-owner-password-recovery-without-touching-the-account) | Written, tested in jsdom against a local mock. Real e-mail not sent |
| A real Supabase project | your account | **Not created. Needs you** (steps 1 to 6 below) |
| Any check against a real project | | **Not run.** Nothing in the repository has contacted Supabase |

Everything in the left column that is "tested" is offline. Whether the real service behaves like the documented
HTTP API (headers, status codes, CDN behaviour) is settled by publishing one episode and listening to it on the phone, then
running `npm run cloud-publish -- verify`.

## What the migrations do

- `public.app_owner`: exactly one row, the owner's user id, inserted by you from the SQL editor. No API role can write it.
- `public.episodes`: the catalog, one flattened manifest entry per episode (only allow-listed listener metadata).
  Constraints tie `audio_path` to `episodes/<id>/<revision>.mp3` and `revision` to the start of `audio_sha256`.
- Private bucket `listening-audio` (`public = false`, MP3 only, 50 MB limit).
- RLS is on for every table; `anon` has **no** privileges and no policy; every policy is `to authenticated` and requires
  the caller to be the owner. Default is deny.
- `20261120000100_private_catalog.sql` is the **read** side. `20261120000200_owner_write.sql` lets the owner's own session
  insert and delete episodes and objects (needed for the stage 2c uploader without a
  service-role key). Objects can be added or removed, never overwritten. If you prefer a read-only phone session, skip it and
  seed through the SQL editor.
- `20261121000100_episode_transcripts.sql` adds `public.episode_transcripts`, the **text** of a published episode (see
  [Episode text](#episode-text-issue-62)).

## Episode text (issue #62)

**Data model.** One row per episode **and audio revision** in `public.episode_transcripts`:

| Column | Meaning |
| --- | --- |
| `episode_id` | The catalog row it belongs to. A foreign key to `episodes(id)` with `on delete cascade`: deleting an episode deletes its text in the same statement. |
| `revision` | The first 16 hex digits of the MP3's SHA-256, the same value as `episodes.revision`. The phone asks for the text of the revision it has loaded, so text made for another version of the recording can never be shown or followed. |
| `body` | JSON text: the Japanese lines with their furigana markup (`<ruby>`, `<rt>`), roles, and the verified timings. It is the publisher's allow-list (no source inputs, images, prompts, diagnostics, request ids or paths). Stored as text so the hash below is over the exact bytes that were verified. |
| `body_bytes`, `body_sha256` | Size and SHA-256 of `body`. The database itself rejects a row whose size or hash does not match the text (check constraints), so a stored text is provably the one that was verified. |
| `has_sync` | Whether the body carries timings. Without them the text is read, never followed or jumped to. |

Primary key `(episode_id, revision)`: the text of a **new** audio revision is a row of its own, written before the catalog switches
to it, so a phone still reading the old revision keeps its text until the switch; the older rows are removed only afterwards.

**Access.** Same boundary as the catalog and the audio. RLS is on and `anon` has no privilege or policy. All four policies
(select, insert, update, delete) are `to authenticated` and require the caller to be the owner (`public.app_owner`). The phone reads
the text with the owner's **session** (`GET /rest/v1/episode_transcripts?episode_id=eq.<id>&revision=eq.<rev>`), never through a signed URL,
so there is no bearer link to leak or log; the URL carries only an episode id and a revision. There is no bucket, so there is no public
object. As everywhere else here, the phone and the Windows app share one identity, so a read-only phone screen is a UI precaution,
**not** API-level isolation.

**What the publisher does.** `plan` shows, per episode, the text action (`new`, `replace`, `unchanged` or none), the number of
lines, whether timings are included, and the size, and prints `Text that would leave this PC`. `apply` re-reads the text from the
library right after your confirmation and refuses to send anything that differs from the reviewed plan. The text is derived from the
**same stored library version as the audio** (the audio is hashed again and must equal the approved recording). Timings are published
only when they are all valid, point at existing lines and fit the recording; otherwise the text goes without them and the plan warns
(`timings_not_verified`). An episode that already has its audio in the cloud gets a **text-only** update (`text_only`): no audio is
uploaded and the catalog row is not touched. `verify` reads the text back and compares its hash. `unpublish` removes the text with
the row and checks that none is left.

**Apply it (once, existing project).** Supabase dashboard > SQL Editor > New query > paste and run
[migrations/20261121000100_episode_transcripts.sql](migrations/20261121000100_episode_transcripts.sql). It touches nothing that
exists: no row, policy or bucket changes. Until it is applied, `plan` reports `BLOCKED: text_table_missing` and changes nothing,
and the phone (which never needs the table to play sound) says the text is not published.

**Checked on invented data first.** The migration's behaviour (owner-only access, a stranger and anonymous callers refused, the
size/hash/revision checks, cascade on delete, rollback and re-apply) is tested on a throw-away PostgreSQL in
`tests/generation/supabase-policies.test.js`, and the whole publish, read, update and delete path against the local mock in
`tests/generation/cloud-publish.test.js` and `listener-page.test.js`, with synthetic episodes. Only then publish a real,
already approved episode through `npm run cloud-publish` or the desktop screen, and `verify`.

## Prerequisites

- Node and `npm install` done.
- A Supabase account. The free plan is enough; nothing here needs a paid feature.
- Only values for **your own project**. Never the secret key, the service-role key, the database
  password or any Azure key. The page and the scripts refuse a secret key on sight.

## Owner setup (once)

1. **Create the project.** Dashboard > New project, Free plan, an **EU region**. Note the project URL
   (`https://<ref>.supabase.co`). Do not enable anything paid.
2. **Disable public sign-up.** Authentication > Sign In / Providers > turn off **Allow new users to sign up**
   ([documented here](https://supabase.com/docs/guides/auth/general-configuration)). Leave anonymous sign-ins off.
3. **Create the owner user** (Authentication > Users > Add user > Create new user, tick auto-confirm).
   Choose the password in the dashboard, not in chat.
4. **Apply the migrations.** SQL Editor > New query > paste and run, in this order:
   1. [migrations/20261120000100_private_catalog.sql](migrations/20261120000100_private_catalog.sql)
   2. [migrations/20261120000200_owner_write.sql](migrations/20261120000200_owner_write.sql)
   3. [migrations/20261121000100_episode_transcripts.sql](migrations/20261121000100_episode_transcripts.sql) (the episode text, issue #62)
   4. Then mark yourself as the owner (replace the address; it must report `INSERT 0 1`):

      ```sql
      insert into public.app_owner (user_id)
      select id from auth.users where email = 'YOUR-OWNER-EMAIL';
      ```
5. **Copy the publishable key** (Connect dialog, or Project Settings > API Keys): the one that starts with
   `sb_publishable_`. Not the secret key. It is designed to be public; RLS is what protects the data
   ([key types](https://supabase.com/docs/guides/getting-started/api-keys)).
6. **Check the dashboard once:** Authentication > Sign In / Providers shows sign-up **off**; Storage shows `listening-audio`
   as **Private**; Database > Tables shows RLS **enabled** on `app_owner`, `episodes` and `episode_transcripts`.

## Check the project (dashboard, once)

The row-level-security rules are tested on a real PostgreSQL in `tests/generation/supabase-policies.test.js`. What only the live project can
show is configuration, so check it in the dashboard after setup (the list in step 6 above, and the table at the end of this file):

- sign-up is **off** and anonymous sign-ins are **off**;
- `listening-audio` is **Private**, MP3 only, 50 MB;
- RLS is **enabled** on `app_owner`, `episodes` and `episode_transcripts`.

Then publish one episode you have approved (see [publishing](#publishing-approved-episodes-stage-2c-npm-run-cloud-publish)),
run `npm run cloud-publish -- verify`, and listen to it on the phone: seeking exercises HTTP Range, and a short-lived signed URL
is renewed by the player without losing your place. Signed URLs and the token in them are bearer credentials, and a URL that was
already fetched may still be served by the CDN after it expires; both are documented limits (see the plan).

### Try the page locally

```powershell
Copy-Item listener\config.example.js listener\config.js   # then edit: your project URL and publishable key
py -m http.server 5174 --bind 127.0.0.1 --directory listener   # http://127.0.0.1:5174/ (any static file server will do)
```

Sign in as the owner: the catalog lists the published episodes; **Слушать** plays one through a freshly signed URL. `config.js` is
git-ignored. To test on the iPhone, deploy the page (below) and open it there. The local server above is for trying the page only:
it does not send the security headers that `vercel.json` adds.

### Deploy the static page

[Vercel Hobby](https://vercel.com/docs/plans/hobby) is free for personal, non-commercial use. The Vercel project
`japanese-shadowing-listener` is **not connected to Git**; the GitHub Action
[deploy-listener.yml](../.github/workflows/deploy-listener.yml) deploys it:

| When | What happens |
| --- | --- |
| A change under `listener/` is merged to `master` (or the workflow is started by hand on `master`) | The listener tests run, then the folder is deployed to **production** (`https://japanese-shadowing-listener.vercel.app`), then the live site is checked (every file answers 200, the security headers are present, `config.js` holds no secret key) |
| A pull request from this repository changes `listener/` | Tests run. Preview is off by default. For an authorized browser UAT, put `<!-- listener-preview FULL_HEAD_SHA -->` (substitute the exact 40-character commit) in the body before the qualifying PR run. A new commit needs new approval. `<!-- no-listener-preview -->` takes precedence; editing the body alone does not deploy. |

**One-time setup (owner).** Settings > Secrets and variables > Actions:

| Kind | Name | Value |
| --- | --- | --- |
| Secret | `VERCEL_TOKEN` | A token created at Vercel > Account Settings > Tokens (scope: your account; an expiry is a good idea) |
| Secret | `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` | `orgId` and `projectId` from `listener/.vercel/project.json` |
| Variable | `LISTENER_SUPABASE_URL`, `LISTENER_SUPABASE_PUBLISHABLE_KEY` | The project URL and the **publishable** key: the same public values as in your local `listener/config.js` |

The workflow writes `listener/config.js` from the two variables with
[write-listener-config.js](../scripts/write-listener-config.js), which refuses a secret or service-role key and anything that is not a
`https://<ref>.supabase.co` address. Never put a secret key in a variable. To roll back a bad release, run `vercel rollback` (or
promote an earlier deployment in the Vercel dashboard). If the token is ever exposed, delete it in Vercel and create another.

**Manual fallback** (the same result, from a PowerShell window with the Vercel CLI installed and signed in):

```powershell
cd listener
vercel deploy --prod   # the CLI uploads this folder, including your local config.js
```

The CLI deploy does not consult `.gitignore`, so your local `config.js` is uploaded. [.vercelignore](../listener/.vercelignore) keeps
stray files out. After deploying, open `/config.js` once to confirm it holds only the URL and the publishable key.
[vercel.json](../listener/vercel.json) sends a strict Content-Security-Policy (`default-src 'none'`, scripts only from the page
itself, connections and media only to `https://*.supabase.co`), `no-store`, `noindex` and `frame-ancestors 'none'`. Tighten
`*.supabase.co` to your exact host if you like.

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
if (-not (Test-Path listener\config.js)) { Copy-Item listener\config.example.js listener\config.js }   # then edit it: project URL and publishable key
py -m http.server 5174 --bind 127.0.0.1 --directory listener        # http://127.0.0.1:5174/  (keep this window open)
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
5. Optional tidy-up: remove the Redirect URL from the dashboard when you no longer need recovery.

If the page says the link is invalid or expired, it was already used, too old, copied incompletely or from another project:
request a new e-mail. If you did not request an e-mail, ignore it. If a recovery e-mail or link may have been seen by someone
else, request a fresh one and complete it; that ends every earlier session.

What the offline tests cover is in `tests/generation/listener-recovery.test.js` (against a mock of Supabase Auth). **Not yet
verified against the real service:** that your project's e-mail template still uses `{{ .ConfirmationURL }}` (the default, which
produces the fragment this page reads), the real e-mail delivery and rate limits, and the password rules (Supabase's minimum
length and leaked-password checks) as configured for your project.
## Publishing approved episodes (stage 2c): `npm run cloud-publish`

A manual, opt-in command for the Windows PC that sends the episodes **you approved** to the private catalog and bucket. There is
no background sync and no scheduler. It signs in as the one owner (`fgolos@gmail.com`) with the publishable key and a hidden
password prompt: no service-role or secret key, no extra account, nothing stored. **Plan is the default:** it reads the cloud and
changes nothing. Only `apply`, with a plan you reviewed and typed back, can change the cloud.

> **Security boundary, stated plainly.** Windows and the iPhone sign in with the **same Auth identity**, so they hold the **same
> Supabase row-level-security permissions**, including the permission to insert, update and delete episodes and objects (the
> `owner_write` migration). The phone page is built without any upload, edit or delete control, and a test keeps it that way, but
> that is a UI precaution: it is **not API-level authorization isolation**. Whoever holds the phone's session could call the same
> write APIs. What actually protects you from mistakes is the approval step, the reviewed plan, the typed confirmation, the
> preconditions in this tool, and keeping the phone and its sessions yours. A separate publisher identity was considered (issue
> #44) and declined by the owner; this PR does not add one.

### What it guarantees

| Rule | How |
| --- | --- |
| Only what you approved leaves the PC | The package must verify (`verifyPackage`), and **every entry is re-checked against the current local library**: a saved, study-ready, real-speech episode, whose audio still has the entry's SHA-256, with a current approval that names the same recording **and** the same listener details. A hand-written or edited manifest, test audio, a record that is not a library episode, a revoked or outdated approval, or a file that is not an MP3 is refused |
| Plan before change | `plan` computes a canonical plan from the package and the **complete** remote catalog (pages and totals are checked; a partial listing is an error) and saves it. No audio is transmitted while planning |
| Exact, fresh, confirmed | `apply` recomputes the plan from the current state. It must be byte-identical to the saved plan (the package entries, the remote catalog, the state of the objects, the project and the owner are inside the hash), at most an hour old, unedited, and you must type its id. The local library and approvals are not hashed: they are **re-verified** right after the confirmation, before the first byte is uploaded, and again before the catalog is switched. Anything else stops with nothing changed |
| Immutable, content-addressed objects | `episodes/<id>/<revision>.mp3`, never an upsert. An existing object at that path with a different size is a blocker; it is never overwritten. The bytes sent are the very bytes that were hashed in memory |
| Bytes before pointers | Every MP3 is uploaded and **read back** (size and SHA-256, not ETag) before any catalog row is inserted or switched. A catalog row never points at missing or unverified bytes. Each write has a precondition on the row's current state |
| Safe retries | A lost connection or a failed step leaves only verified objects. `plan` then sees what is already there ("object present") and applies only what is left. Nothing is atomic across Storage and Postgres, and nothing here pretends it is |
| No implicit deletes | An episode missing from the package is a **warning**. An empty package deletes nothing. Sync never deletes anything except the text of a replaced recording (older text of the same episode, after the catalog points at the new one). Old audio revisions stay until an explicit `gc` |
| Protected records | Any record whose id is not a library episode id (for example one added by hand) is never touched by sync, `unpublish` or `gc`. Remove such a record yourself, with the Storage API or the dashboard (object first, then the catalog row) |

### Windows PowerShell: the reviewed workflow

Nothing below runs automatically. Do the first real upload only after you have **separately authorised publishing that
recording**; until then use disposable test audio only.

```powershell
cd <path to this repository>

# 1. Choose and approve (reads the library, changes nothing in it). Only study-ready real-speech episodes qualify.
npm run publication -- list
npm run publication -- approve <episode-id> --note "first listening copy"
npm run publication -- export --out runtime\publication\pkg-001
npm run publication -- verify runtime\publication\pkg-001

# 2. Connection values for THIS window only. The password is never an environment variable.
$env:SUPABASE_URL = "https://<your-ref>.supabase.co"
$env:SUPABASE_PUBLISHABLE_KEY = "sb_publishable_..."
$env:CLOUD_PUBLISH_EMAIL = "fgolos@gmail.com"

# 3. PLAN (the default, read-only). Asks for the password at a hidden prompt, then prints and saves the plan.
npm run cloud-publish -- --package runtime\publication\pkg-001
#    Read it: new / revised / details-only / text-only / unchanged, the audio and the text that would leave this PC, the size,
#    warnings (episodes missing from the package, protected records, free-storage use, timings that could not be verified),
#    and any BLOCKED line.

# 4. APPLY exactly that plan. It re-plans, refuses a stale or edited plan, and asks you to type the plan id.
npm run cloud-publish -- apply --plan "<the plan file printed in step 3>" --package runtime\publication\pkg-001

# 5. VERIFY: reads every published MP3 and its text back and checks their SHA-256 against what you approved.
npm run cloud-publish -- verify --package runtime\publication\pkg-001
```

Published only if the plan said `Audio that would leave this PC: N file(s)` and `Text that would leave this PC: N episode(s)` and you
typed the id. Plans are saved under `runtime\publication\plans\` (next to the approvals, never inside the library) and are never
overwritten. A plan holds only the allow-listed listener details, hashes, sizes and line counts: no text, source inputs,
diagnostics, password or token.

**Explicit unpublish** (exact ids; there is no "all"; emptying the catalog needs `--allow-empty-catalog`). It is a plan too:

```powershell
npm run cloud-publish -- unpublish --id <episode-id>
npm run cloud-publish -- apply --plan "<the plan file printed above>"
```

The catalog row is removed first (the database removes its text with it) and then its objects through the Storage API, so the catalog never points at a removed object. To
make it stay gone locally too, run `npm run publication -- revoke <episode-id>` so the next package does not include it.

**Clean up superseded revisions** later, after a grace period (default 7 days, minimum 1). Only objects under a library episode id
that no catalog row points at are candidates. The grace period counts from the object's **upload** time, not from the moment a newer
revision replaced it, so run `gc` only when you no longer need to roll back to an older recording (if it is already gone, publishing the
restored recording again simply uploads it again):

```powershell
npm run cloud-publish -- gc --older-than-days 7
npm run cloud-publish -- apply --plan "<the plan file printed above>"
```

**Rollback.** The cloud copy is disposable and the library is the source of truth. To take an episode off the phone, `unpublish` it.
To return to an earlier recording, restore it locally, approve and export it again, then plan and apply (the old revision is kept until
`gc`, so the plan shows its object as already present; if `gc` removed it, it is uploaded again). Nothing here ever changes `runtime\library` or `.env`.

### Limits, costs and cautions

- **Free storage is 1 GB** and **5 GB uncached plus 5 GB cached egress** a month. The plan shows the projected storage (catalog
  bytes plus the upload; a lower bound, because kept old revisions and unlisted objects also count) and refuses to go over 1 GB.
  Each uploaded MP3 is downloaded once to verify it, which counts as egress. A free project may pause after about a week without
  activity; this tool is not a keep-alive.
- A single MP3 may be at most **50 MB** (the bucket's own limit) and must look like an MP3.
- The session lasts as long as the command runs and is signed out at the end. The access token is never written anywhere; the
  output is scrubbed of the password, the key and anything that looks like a token.
- **Migration history.** The live project's migration versions (`20261120080124`, `20261120080131`) do not match the file names in
  `supabase/migrations/` (`20261120000100`, `20261120000200`). Do **not** run `supabase db push` or `supabase migration repair` to
  "fix" that blindly. The text table (`20261121000100`) is applied by pasting it into the SQL editor, like the first two; if you ever
  reconcile the history, do it deliberately and read the diff first.
- Tests use synthetic episodes, temporary folders and a local mock of the Supabase API: `tests/generation/cloud-publish.test.js`.
  **No real episode has been uploaded and no real project has been written to by this change.**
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
  owner (the catalog, the storage policies and the episode text: size, hash and revision checks, cascade on delete), plus rollback and re-apply. It looks in `PG_BIN`, `C:\Program Files\PostgreSQL\*\bin` and `/usr/lib/postgresql/*/bin`;
  it **skips** if none has `initdb`, `pg_ctl` and `psql`. A stand-in for the Supabase roles and storage tables lives in
  `supabase/tests/supabase-shim.sql` and is never applied to a real project.
- `listener-client.test.js`: the tiny client and the page in jsdom, plus static rules (no key or connection string, no inline
  script, no unsafe DOM calls, strict CSP, `config.js` ignored). `listener-shared.test.js`: the two scripts the listener shares with the
  Learning App are byte-identical copies.

## Roll back and clean up

Order matters, and storage objects must be removed through the Storage API or dashboard, **not SQL** (SQL deletion
[orphans the files](https://supabase.com/docs/guides/storage/management/delete-objects)).

1. If a record that the publisher did not create is left in the catalog, remove its object through the Storage API or the
   dashboard first, then its catalog row.
2. SQL Editor: run [rollback/20261121000100_episode_transcripts_down.sql](rollback/20261121000100_episode_transcripts_down.sql)
   (deletes every published text; audio and catalog stay; republish from the PC to put the text back).
3. SQL Editor: run [rollback/20261120000200_owner_write_down.sql](rollback/20261120000200_owner_write_down.sql).
4. Dashboard > Storage > `listening-audio`: select all > Delete, then delete the bucket.
5. SQL Editor: run [rollback/20261120000100_private_catalog_down.sql](rollback/20261120000100_private_catalog_down.sql).
6. Authentication > Users: delete any other user you created.
7. Optional: `vercel remove <deployment>`, or delete the Supabase project entirely (Project Settings > General).

Rolling back step 3 alone is a safe way to make the phone session read-only again (the text table keeps its own write policies:
roll back step 2 as well if the owner session must not write text).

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
| Users | the owner only | Authentication > Users | | |
| RLS | enabled on `app_owner`, `episodes`, `episode_transcripts` | Database > Tables | | |
| Bucket `listening-audio` | private, MP3 only, 50 MB | Storage | | |
| `npm run cloud-publish -- verify` | the published episode verifies | this repository | | |

Free-plan limits and the pause policy are recorded, with sources and dates, in the plan.
