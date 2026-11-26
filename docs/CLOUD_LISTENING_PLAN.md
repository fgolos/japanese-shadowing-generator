# Cloud listening, stage 1: private publishing contract and iPhone playback plan

Issue #39. **Nothing in this document is deployed.** No account, project, bucket, credential,
upload or cost exists. This stage delivers (1) a written, reviewable architecture and (2) a small
offline slice that proves the *publication boundary* locally. The next stage starts only after the
owner approves the provider and any account or payment step (see
[Decisions for the owner](#decisions-for-the-owner)).

Stage 2b (issue #41) adds a free-tier Supabase proof of concept: see [section 7b](#7b-stage-2b-the-supabase-proof-of-concept)
and the runbook in [supabase/README.md](../supabase/README.md). It is written and tested offline; **no real project has been created or contacted yet**.

Labels used below: **Implemented** (in this PR, tested), **Proposed** (a design, not built),
**Needs approval** (an owner decision first).

## 1. What the application is today (traced, not assumed)

| Piece | How it works now | Source |
| --- | --- | --- |
| Server | One long-running Node `http` process. It reads and writes the local disk and runs generations that take minutes and stream progress. | `server/index.js` |
| Library | `runtime/library/index.json` plus one folder per episode id (UUID). Each package: `audio.mp3`, `sync.json`, `script.txt`, `generation-result.json`, `diagnostics.json`, `study.json`, and `source-inputs/` (the request, **possibly including the owner's textbook images**). Later versions live under `versions/<id>/`, `package-versions.json` names the active one. | `server/generation/libraryStore.js` |
| Listener metadata | `GET /api/library/episodes`: lean records built from the index only. `studyReady` is true only when the recorded speech mode is real **and** generation was not mock. Topic tags are what was *requested* (`requestedTopicIds`), never proven coverage. | `libraryEpisodeView.js`, [REAL_LIBRARY_METADATA.md](REAL_LIBRARY_METADATA.md) |
| Media | `GET\|HEAD /api/library/lessons/:id/audio` streams the active MP3 with `Accept-Ranges` and `206`/`416`. Separate `/artifacts/<requestId>/lesson.mp3` URLs are short-lived (TTL) and are **not** a publishing source. | `server/index.js` |
| Player | Plain-DOM static app, one `<audio>` element, real `ended`/`timeupdate` events. Resume, queue, listened marks and speed live in `localStorage` (`learningApp.v1`). | `learning-app/app/`, [LEARNING_APP.md](LEARNING_APP.md) |
| Matching | Pure, environment-neutral functions in `learning-app/scripts/topic-matching.js`, run on the server today and loadable in a browser. | |
| Study Context | A local file (`runtime/study-context.json`): your current lesson and topics. Desktop only. | |

Consequences that shape the design:

1. **The Node server cannot simply be moved to Vercel.** Its work is local-disk, long-running and
   streaming. Vercel Functions are short-lived functions, and (per Vercel's documentation, checked
   2026-11-19) a function request or response body is limited to 4.5 MB unless streamed, while an
   episode MP3 is about 2 MB per few minutes and will exceed that for longer ones. Audio must be
   served by storage, not through a function.
2. **The listener app is already a static front end** that needs only four reads: the grammar
   catalog, the lean episode list, the audio bytes, and (optionally) a current lesson. That is the
   part worth publishing. Generation, the Study Context file, Azure and the planner stay on the desktop.
3. **The library holds private material that must never be published**: source inputs, textbook images,
   the transcript and generation result, diagnostics and request ids.

## 2. Options compared (Proposed)

| | **A. Vercel (static) + Supabase** (recommended) | **B. Cloudflare Pages + R2 + Access** |
| --- | --- | --- |
| Front end | Static PWA files on Vercel. No Vercel Functions needed. | Static files on Pages. |
| Sign-in | Supabase Auth. Sign-ups switched **off**; one owner account. | Cloudflare Access (one-time PIN or Google) in front of the whole site and the media. |
| Per-user authorization | Row Level Security on the catalog table and on the private storage bucket: only the owner's `auth.uid()` can read or write. | Access policy is "owner's e-mail only". No per-row logic, which is enough for one user. |
| Catalog data | Postgres table `episodes` (a copy of the manifest rows). | A `catalog.json` object in R2 (or D1). Needs a small Worker to serve it behind Access. |
| Media + Range | Private bucket. Short-lived **signed URL** per episode. Storage must answer `Range` with `206` (to be proven, see stage 2b). | R2 object served through a Worker that checks the Access JWT and forwards `Range`. More code to write and own. |
| Publishing | Desktop uploader signs in as the owner (not with a master key) and uploads under RLS. | Desktop uploader uses an R2 API token scoped to one bucket. |
| Cost (small personal use) | Free plan is probably enough (see [cost checklist](#cost-checklist)), but free projects **may pause after about a week of low activity**. Pro is 25 USD a month. | R2 has a free storage allowance and no egress fees (recalled, not re-verified). Access is free for a few users. Likely the cheapest, but not zero effort. |
| Custom code | Smallest: static client + `supabase-js` + one uploader script. | A Worker for auth/Range/catalog, plus deploy tooling. |
| Main risk | Free-tier pause; vendor lock-in on RLS and Auth. | More security-sensitive custom code (the Worker) written by us. |

Neither requires the desktop to be online. The honest zero-cost baseline, **not** a cloud option, is
reaching the desktop server from the phone over a private network (for example Tailscale): no upload,
no cloud account, but the PC must be on and awake. It is worth keeping in mind as the fallback.

**Recommendation: A**, because it has the least custom code and gives real per-user authorization for
free. Choose B only if the pause behaviour or Supabase lock-in is unacceptable. This is an owner decision.

## 3. Trust boundaries (Proposed)

```
 WINDOWS DESKTOP (trusted)                    CLOUD (private)                 IPHONE (untrusted device)
 ------------------------------               ------------------------        ------------------------
 Azure + model keys (.env)  --X--> never leave the desktop
 runtime/library (source of truth)
 approvals + export package  --(stage 2c uploader, owner login)-->  private bucket  <--signed URL--  static PWA
                                                                    + episodes table <--RLS read---  (owner session)
                                                                                                     localStorage: resume, queue
```

Rules:

- **No Azure or model key, no service-role key and no upload credential in any front end.** The only
  key a front end holds is the cloud provider's public client key, which is harmless without a valid owner session and RLS.
- **No public bucket, no public listing, no directory browsing.** A private object is reachable in exactly two ways
  (see [Two ways into a private object](#two-ways-into-a-private-object)): a request carrying the signed-in owner's session,
  or a short-lived signed URL that the signed-in owner requested.
- **Only approved, study-ready, real-speech episodes ever leave the desktop** (section 5).
- **The cloud copy is disposable.** The desktop library stays the source of truth; the cloud can be
  rebuilt from a package.
- The grammar catalog is derived from textbook contents. On a public static host it would be world
  readable, so it is served **after login** (from the table or private storage), not as a public file.

### Two ways into a private object

Keep these two paths apart in the design, the policies and the tests. Supabase documents them for private buckets: every
operation is subject to RLS policies, and a download is possible only with the user's JWT in an authorization header, or
through a signed URL valid for a limited time.

| | **Unsigned request** to a private object | **Request with a valid signed URL** |
| --- | --- | --- |
| Who can succeed | Only the signed-in owner (RLS on `storage.objects`) | **Anyone who holds the URL**, signed in or not |
| Is RLS checked when the URL is used? | Yes | No: the signature is the permission |
| Anonymous caller | Must be refused. Prove it in stage 2b with a request that has no session, and with a second throw-away user | Succeeds until the URL expires |
| Revocable | Immediately, by changing the policy or the account | **Not individually.** See below |

**A signed URL is a bearer URL**: possessing it grants temporary access, so treat it like a password. It must not be logged,
pasted into a chat, kept in the address bar or stored. A single signed URL cannot simply be revoked. Per Supabase's
documentation, signed URLs stay valid until they expire even if you change the account or the Auth keys; the only revocation
is **all at once**, by rotating the project's storage URL signing key and then revoking the previous one (after which existing
signed URLs fail), and a copy already in the CDN cache can keep being served until the cache is purged. Consequences:

- Use a short expiry (long enough for one listening session, re-signed when the player reports an error), never "forever".
- Sign per play, in the signed-in client, not in a stored catalog row.
- Write down the emergency procedure: rotate the signing key, revoke the old one, purge the CDN cache for the bucket.
- Tell nobody a signed URL; share nothing by link. If sharing is ever wanted, that is a new design.

## 4. Catalog vs media vs client state (Proposed)

| Kind | Where | Content |
| --- | --- | --- |
| **Catalog** (small, queryable) | Cloud table `episodes`, one row per published episode | id, revision, title, goal, intent, lesson number, requested topic ids, duration, created date, audio path/bytes/hash. The same shape as one manifest entry (section 6). |
| **Media** (large, immutable) | Private bucket, path `episodes/<id>/<revision>.mp3` | The MP3 only. The path contains the content revision, so an object never changes after upload. |
| **Client state** (per device) | The browser's `localStorage` on each device | Resume position, queue, listened marks, speed. **First version stays browser-local**, exactly like today. Desktop and iPhone will disagree about progress until an optional later phase. |

Matching ("exact" and "partial" topics) runs in the client with the existing shared module over the
catalog rows. The phone's *current lesson* is an **explicit local setting** on the phone (a lesson number the owner picks
and can change, kept in the browser like resume and queue). It is **never inferred** from the newest published recording: the
newest recording says what was generated last, not where you are in the textbook, and a wrong guess would quietly steer Practice
to the wrong lesson. Until it is set, Practice asks you to choose a lesson instead of preselecting one (decision D5). The desktop's
Study Context file is not synchronised in this stage.

## 5. Approval and publication lifecycle

### Implemented (offline)

An episode is a **candidate** only if it is study ready (real speech, not mock) and its MP3 exists.
Test audio (a mock tone) and text-only scaffolds are refused at approval and again at export.
Approval is an **explicit owner command**; nothing is approved automatically, and approving does not
publish anything.

```text
status               meaning
not_study_ready      test audio or no audio: can never be approved
audio_missing        the file is gone from the library
not_approved         eligible, waiting for your decision
approved             approved for exactly this recording AND exactly these listener details
needs_reapproval     the recording or a listener detail changed since approval; list shows which
```

- **Stable id**: the local episode UUID is the published id. It survives renames, favourite changes and regeneration.
- **Revision**: the first 16 hex characters of the MP3's SHA-256. An approval names a revision. A
  regenerated or restored recording has a different revision, so it is **not** exported until you
  approve it again; restoring the approved version makes it qualify again without a new decision.
- **Approved details**: an approval also stores a snapshot of the exact allow-listed listener details (title, goal, intent,
  lesson, requested topic ids, coverage, duration, created date: the same fields the manifest carries, nothing private). If
  any of them changes (for example a rename or new topic tags), the episode is `needs_reapproval` and is left out of the next
  export, even when the recording is identical. `list` names what changed; `approve` prints what you are approving. Changing
  something the listener never sees (favourite, play count) does not matter, and changing a detail back restores the approval.
  Approvals made before details were recorded (file version 1) count as "details not recorded" and must be given again.
- **Where approvals live**: `runtime/publication/approvals.json` (next to the library, or
  `PUBLICATION_ROOT`). Approving, revoking and exporting never change the library.
- **Export** writes a package folder: `manifest.json` plus `audio/<id>-<revision>.mp3`. The manifest is
  built from an allow-list (section 6). The folder must be new or empty and not overlap the library.
  A failed export is rolled back; the manifest is written last, so a folder with a manifest is complete.
- **Verify** re-checks any package folder (schema, allowed fields and the type of every field, sizes, hashes, stray files). A future
  uploader must run it first. Malformed or hostile manifests give a structured failure, never an exception. The package may
  contain **no symbolic links or Windows junctions**: the folder itself, `manifest.json`, `audio/` and every MP3 are checked
  without following links, and anything that resolves outside the package is rejected.

### Implemented (stage 2c, issue #45): the owner-run publisher

`npm run cloud-publish` (code in `server/cloudPublish/`, runbook in [supabase/README.md](../supabase/README.md)) syncs an approved,
verified package to the private catalog and bucket. It is manual, opt-in and **plan-first**: it signs in as the one owner with the
publishable key and a hidden password prompt, reads the complete remote catalog, and changes nothing until `apply` is given a plan
that is identical to a fresh recomputation, less than an hour old, unedited and confirmed by typing its id. It was built and
tested **offline against a local mock with synthetic episodes; no real episode has been uploaded**, and the first real upload
needs its own owner authorisation.

| Situation | What the publisher does, in this order (so a failure never leaves a dangling row) |
| --- | --- |
| New episode | upload the MP3 to `episodes/<id>/<revision>.mp3` (never an upsert), read it back and check size and SHA-256, then insert the catalog row |
| New revision of a published episode | upload and verify the new object, then switch the row with a precondition on the old revision. **The old object is kept**; `gc` removes it later, after a grace period that counts from the object's upload time |
| Same recording, new title or topics | update the catalog row only; no audio is sent |
| Episode in the cloud but not in the snapshot | **a warning only**. Sync never deletes. Removing an episode is the separate, explicit `unpublish --id <id>` (also a reviewed plan; row first, then its objects through the Storage API) |
| Interrupted run | safe to repeat: object paths are content-addressed, only verified objects are ever pointed at, and the next plan sees what already exists and applies only the rest |
| Empty snapshot | publishes nothing and deletes nothing; `unpublish` of every published episode needs `--allow-empty-catalog` |
| Any record whose id is not a library episode id (for example one added by hand) | protected: never touched by sync, `unpublish` or `gc` |

Before anything is planned, every package entry is re-checked against the **current local library and approvals** (study-ready real
speech, audio hash, approved recording and exact listener details), so a hand-written or edited manifest, test audio or a revoked
approval cannot be published even if it passes the package's own schema check.

**The security boundary, said once more.** Windows and the iPhone use the **same Auth identity** and therefore hold the **same
RLS permissions**. The listener page has no upload, edit or delete control, which is a UI precaution and **not API-level authorization
isolation**. A separate publisher identity (issue #44) was proposed and declined by the owner. The accepted trade-off: protection
comes from the approvals, the reviewed plan, the confirmation and the preconditions, and from keeping the phone's session private.
Deleting an episode locally never deletes it in the cloud by itself.

### Implemented (issue #46): publishing from the desktop app

The learning app's «Опубликовать на iPhone» dialog drives the same approval, export, plan, apply and verify code for **one chosen
episode** (`server/cloudPublish/uiService.js`, `uiRoutes.js`, `uiGuard.js`; guide in [PUBLISH_TO_IPHONE.md](PUBLISH_TO_IPHONE.md)).
It adds no backend, account or migration. The owner password is typed into the dialog, sent once over loopback and used only to sign in.
Since issue #51 the Supabase session is **one per app run**, held in server memory only (30 minutes idle or 8 hours in total, never ended under a
running job, ended by «Выйти из облака» or a restart), so several episodes can be published in turn without a second password; each episode keeps
its own approval, reviewed plan and confirmation. The same session makes **one** authenticated catalog read per refresh and compares it with the
local episodes to show «Опубликовано / Изменено после публикации / Не опубликовано / Не проверено» in «Мои занятия»; the last result is kept in
memory only and is labelled historical after logout, expiry or a failed refresh. Persistent login across restarts is not implemented (it would need
a separately reviewed, opt-in design). Because the server listens on all
interfaces, every `/api/publish/*` request must come from a loopback peer with a `localhost`/`127.0.0.1`/`[::1]` Host, a same-origin
`Origin`, a JSON content type and the per-run token, otherwise it is refused. There is no delete-everything, garbage-collection or overwrite
route; the only removal is «Удалить из облака» for **one** episode (issue #52), which reuses the `unpublish` plan and apply above (exact UUID, stale-plan
check, row first, last-episode guard, non-library records protected), needs a typed confirmation, and never touches the local library.
Because the row goes first, an interrupted removal leaves a "not published" episode with audio still stored; «Проверить остатки в облаке» opens the
same plan for that one episode as a read-only check, on request only (no Storage scan per card), so the removal can be finished after a restart.
The shared-identity limit above is unchanged: this is a convenience front end, not authorization isolation.
## 6. The package contract (Implemented)

```json
{
  "schemaVersion": 1,
  "kind": "japanese-shadowing-publication",
  "generatedAt": "2026-11-19T20:00:00.000Z",
  "episodes": [{
    "id": "<local episode uuid>", "revision": "<16 hex>", "title": "...",
    "goal": "speak|grammar|shadow|dialogue", "intent": "current_lesson|mixed_review|dialogue|custom",
    "lessonNumber": 25, "currentTopicIds": ["mn-25-tara"], "reviewTopicIds": [], "requestedTopicIds": ["mn-25-tara"],
    "coverage": { "basis": "requested", "verified": false },
    "durationSec": 180, "createdAt": "...",
    "audio": { "file": "audio/<id>-<revision>.mp3", "contentType": "audio/mpeg", "bytes": 2145645, "sha256": "<64 hex>" }
  }]
}
```

An approval covers exactly the fields above (recording plus listener details), so the package can only contain what the
owner approved. **Deliberately absent from the package**: source inputs and images, the generation result, diagnostics, request ids,
speech/generation modes, play counts, favourites, local file paths, settings, and any secret. Tests scan every file
of a package for those. Topic tags keep the honesty rule: they say what was *requested*, not proven coverage.

**Since issue #62 (C2) the episode's text is published too, but not inside the package.** The package and the approval are unchanged
(the approval pins the audio revision). The publisher derives the Japanese lines, furigana markup and verified timings from the
**same stored library version as the approved audio** (the audio is hashed again), shows them in the plan, re-reads them after the
confirmation, and writes them to a table of their own, `episode_transcripts`, keyed by episode and audio revision, with the same
owner-only RLS as the catalog. See [supabase/README.md](../supabase/README.md#episode-text-issue-62).

## 7. Staged plan (Proposed)

| Stage | Scope | Gate |
| --- | --- | --- |
| **1 (this PR)** | Design, offline approval/export/verify tool, tests | Owner reviews |
| **2a** | Owner approves provider, plan (free or Pro), account owner and payment method | **Done 2026-11-19**: Vercel Hobby + Supabase Free (EU), one owner, e-mail/password, sign-up off, synthetic data only |
| **2b** | Private bucket, `episodes` table, owner-only RLS, a static test page, and repeatable checks that a signed URL answers `Range` with `206`, that anonymous and other-user requests get nothing, and that signed URLs expire. **Offline part implemented (#41); the run against a real free project is the owner's step** (section 7b) | Owner creates the project and runs the checks |
| **2c** | **Implemented offline (#45):** desktop publisher (section 5), plan by default, owner login, never a master key | Owner approves the first real upload (one episode) |
| **2d** | Static PWA: login, catalog, matching, `<audio>` with a signed URL (refreshed on error), local resume/queue, Media Session, manifest and icon | Real iPhone acceptance |
| **3** | Optional: cross-device resume/queue sync (tiny table), cached/offline listening, quality work | Separate decision |
| **#30** | Phone generation | Explicitly later |

## 7b. Stage 2b: the Supabase proof of concept

Owner decisions, 2026-11-19: Vercel Hobby for a static listener, Supabase Free in an EU region, one owner account with
e-mail/password and public sign-up disabled, private Storage with strict RLS and signed URLs, free tier and **synthetic data only**.

**Implemented and tested offline** (nothing contacts Supabase):

| Piece | Where | Notes |
| --- | --- | --- |
| Migrations and rollbacks | `supabase/migrations`, `supabase/rollback` | Read side and owner-write side are separate files. Default deny: RLS on, `anon` has no grants or policies, every policy is `to authenticated` and requires the caller to be the single row in `public.app_owner` |
| Owner identity | `public.app_owner` | One row (a `singleton` unique constraint), written only from the SQL editor. A stranger can read neither it nor anything else, so the "am I the owner" test in every policy fails for them without a security-definer function |
| Catalog | `public.episodes` | The flattened manifest entry (section 6); `audio_path` must equal `episodes/<id>/<revision>.mp3` and `revision` must be the start of `audio_sha256`, enforced by the database |
| Bucket | `listening-audio` | Private, MP3 only, 50 MB; owner may insert and delete objects, never update (objects are immutable) |
| Listener page | `listener/` (called `cloud-poc/` until the proof of concept grew into the listener) | Plain HTML and one tiny client over `fetch`: no third-party code, no bundler. Holds the publishable key only and refuses a secret or service-role key. Strict CSP, no inline code, text inserted as text. Since issue #59 it is also the owner's mobile listener (player, library, recovery of expired links); see [IPHONE_LISTENER.md](IPHONE_LISTENER.md) |
| Owner password recovery | `listener/reset-password.html` | The official e-mail recovery (implicit flow) with the publishable key only: an explicit click requests the e-mail, the redirect can only be this app's own reset page, the URL fragment is removed from the address bar first, the token is checked locally and by Supabase Auth, kept in memory only, and discarded after a global sign-out. It changes the password of the existing user, so the UUID and the `app_owner` row are untouched; sign-up stays off. Runbook in [supabase/README.md](../supabase/README.md) |
| Checks (**retired**) | was `npm run cloud-poc -- verify` | An owner-run command that ran against a real project with the publishable key and two test users, also tested against a local mock that could be made leaky. It was removed together with its synthetic test tone once the listener was in real use; it remains in git history. The paragraph below records what it proved |

How the proof was structured (historical): the two paths into a private object (above) were checked separately, as an anonymous client and as
a signed-in stranger. The owner's own unsigned read is checked too, so a "refused" result cannot be a misconfiguration that
refuses everyone. The signed-URL checks send **no session header** (the URL alone is the credential), then try a tampered
token and the token reused for another object. Expiry uses two URLs signed for slightly different lifetimes: a URL that was never
fetched must be refused after it expires (a hard check), while a URL that was already fetched is only *reported* if it is still
served, because a CDN copy may legitimately outlive the token (an `INFO`, as the documentation warns).

**Verified on a real PostgreSQL** (local, throw-away, with a stand-in for the Supabase roles): anonymous callers are refused,
a signed-in stranger sees and changes nothing, the owner can manage the catalog and bucket, the constraints reject a row that
points at the wrong path, the rollbacks leave nothing behind, and the migrations apply again. This verifies the SQL and the RLS
logic. It does **not** verify Supabase's own Storage service, Auth, CDN or API gateway.

**Not verified until the owner runs it against a real project** (steps in [supabase/README.md](../supabase/README.md)):

- That the Storage API answers `Range` with `206` and an exact `Content-Range` through a signed URL, and the CDN does too.
- The exact refusal status codes of the real gateway (the checks accept any non-2xx or an empty result, which is the security
  property; they do not pin a code).
- That the real endpoints and payloads match what the checks assume. They follow the documented HTTP API that `supabase-js` uses
  (`/auth/v1/token`, `/rest/v1/<table>`, `/storage/v1/object/sign|authenticated|public|list/...`), but a publishable key sent only
  as an `apikey` header, with no bearer token for anonymous calls, is how the new key format is documented to work and should
  be confirmed by the first run.
- Signed-URL expiry on the real service, and whether a used URL is still served after expiry (reported, not asserted).
- Sign-up really off, the stranger really empty-handed, and the free-plan limits and pause behaviour as they apply to this account.
- Nothing about iPhone Safari: Range from a real device, seeking, lock screen and expiry mid-episode are stage 2d.

Two official facts that shape the proof: a private object can be reached **only** with a signed URL or with the user's
Authorization header on the `/object/authenticated/` route, and you cannot revoke individual signed URLs, though deleting,
moving or renaming the underlying object invalidates that object's URLs. Because paths here carry the content revision, removing
a revision removes access to it.
## 8. Privacy and security checklist (for stage 2)

- [ ] Sign-ups disabled; exactly one account; strong password or passkey; e-mail confirmation on.
- [ ] Bucket private; no public policy; no list permission for anonymous or other users.
- [ ] RLS on every table and on storage objects, tested with a second throw-away user (must see nothing).
- [ ] Signed URLs are treated as bearer secrets: short expiry (one listening session), re-signed on error, never logged, shared or stored; signed per play.
- [ ] Anonymous and other-user requests to an **unsigned** private object are refused (tested separately from signed-URL access).
- [ ] The emergency runbook is written and rehearsed: rotate the storage URL signing key, revoke the old key, purge the CDN cache for the bucket (individual signed URLs cannot be revoked).
- [ ] No Azure/model/service-role/uploader secret in the static site, its build output or its repository.
- [ ] Desktop uploader reads its login from an OS-protected store or a prompt, never from the repository or `.env` of this repo without approval.
- [ ] Content Security Policy and no third-party scripts on the listening site.
- [ ] Only packages that pass `publication verify` are uploaded; only the allow-listed fields leave the desktop.
- [ ] The catalog is served after login, not as a public static file.
- [ ] A written restore path: rebuild everything from the desktop library and a package.
- [ ] Revoke and delete path rehearsed on a throw-away episode first.

## Cost checklist

Provider facts below come from the providers' official documentation, read on 2026-11-19 (links at the end of this section).
Prices and quotas change, so re-check them at decision time.

- [ ] **Supabase Free**: 1 GB of file storage, and an egress quota of **5 GB uncached plus 5 GB cached** per month (uncached and
      cached egress have independent quotas). Pro includes 100 GB storage and 250 GB + 250 GB egress, for 25 USD a month plus usage.
- [ ] **Supabase Free projects may pause**: a Free project with low activity over about a week (roughly 7 days) is paused. Supabase
      says a few user database requests a day are typically enough to avoid it. A paused project can be restored from the dashboard
      for up to a year. Audio streaming alone is not the activity Supabase describes, so the app's catalog query on start-up is
      what keeps the project awake. Paid plans are not paused.
- [ ] **Vercel Hobby** is free (it includes 100 GB of Fast Data Transfer and 1,000,000 function invocations a month), and it is for
      **personal, non-commercial use**. This site qualifies. The non-commercial restriction is in Vercel's fair-use guidelines and
      terms; my fetch of the official page returned only part of its text, so confirm the wording in the current terms. This design needs
      no Vercel Functions, and the MP3s are served by Supabase, not Vercel.
- [ ] Sizing: one episode is about 2 MB (the sample in this library is 2.1 MB), so 1 GB of storage is roughly 480 episodes, and
      5 GB of uncached egress is roughly 2,400 complete plays. A seek can re-request bytes, so keep a margin, and check the usage page
      after the first month.
- [ ] No card attached on the free plans, or a spend cap; a reminder to check usage monthly.
- [ ] A custom domain is optional and has its own yearly cost.

Sources: Supabase [egress](https://supabase.com/docs/guides/platform/manage-your-usage/egress),
[storage pricing](https://supabase.com/docs/guides/storage/pricing),
[project pausing](https://supabase.com/docs/guides/platform/free-project-pausing),
[storage buckets](https://supabase.com/docs/guides/storage/buckets/fundamentals),
[URL signing keys](https://supabase.com/docs/guides/storage/security/signing-keys);
Vercel [Hobby plan](https://vercel.com/docs/plans/hobby) and [fair use guidelines](https://vercel.com/docs/limits/fair-use-guidelines).

## iPhone acceptance checklist (stage 2d; cannot be tested in this PR)

- [ ] Safari: login persists; the installed Home Screen app has **separate storage from Safari**, so log in again after installing.
- [ ] A 10-minute episode plays, seeks and resumes; the first request is a `Range` request and the server answers `206`.
- [ ] Lock screen: title, play/pause, skip and seek controls (Media Session); Bluetooth/car buttons.
- [ ] The screen locks and playback continues; with a queue, the next episode starts by itself after `ended` while locked (iOS may require a user gesture for a new `play()`; if so, keep one `<audio>` element and change its source).
- [ ] Standalone (Home Screen) mode versus a Safari tab: background audio has differed between iOS versions; keep the better one.
- [ ] A signed URL expiring mid-episode recovers without losing the position.
- [ ] Airplane mode and a weak network show a clear Russian message, not silence.
- [ ] Resume position and queue survive a week unused (Safari may clear site data for rarely used sites).
- [ ] VoiceOver reads the Russian controls; Japanese text is read with a Japanese voice.

## Decisions for the owner

| # | Decision | Recommendation |
| --- | --- | --- |
| D1 | Provider: A (Vercel + Supabase) or B (Cloudflare) | **Decided 2026-11-19: A** (Vercel Hobby + Supabase Free, personal and non-commercial) |
| D2 | Free plan (may pause after about a week of low activity) or Pro | **Decided: Free**, no paid service without a separate decision; restore from the dashboard if it pauses |
| D3 | Sign-in method | **Decided: e-mail and password**, one owner, public sign-up off |
| D4 | How the desktop uploads | **Decided 2026-11-20: the owner's own login session (the same identity as the phone) with RLS, no service-role key.** A separate publisher identity (#44) was declined |
| D5 | Where the phone gets its "current lesson" | An explicit local setting you choose; never inferred from the newest recording |
| D6 | Publish transcripts too | No for v1 (audio and tags only). **Decided 2026-11-21 (#62): yes, the owner's own Japanese text, furigana and timings, to the existing Supabase, owner-only; not public, not paid** |
| D7 | Old revisions after republishing | Delete after a short grace period |
| D8 | Who owns the account and pays, and which region | **Decided: the owner's own account, an EU region, nothing paid** |
| D9 | Approval stays a CLI step, or gets a button in the desktop app | CLI for now (it prints exactly what is approved) |

## Known gaps and risks

- Real iPhone behaviour (background audio, lock screen, Range through Supabase signed URLs) is **unproven**; the real-project run of stage 2b settles Range from a desktop client, and only stage 2d can prove the phone.
- Stage 2b was also run live by the owner on a synthetic tone (27 of 27 checks). Stage 2c (the publisher) is different: it was written and tested only offline against a mock with synthetic episodes, so the first real publication is the first time it meets the real service. Do not read a green offline run as proof about the provider.
- The test page's CSP allows `https://*.supabase.co`, so a different project's host would also be permitted; tighten it to your exact host if that matters.
- The owner-write migration, together with the owner's decision to use ONE Auth identity, means the phone's session has the same permissions as the Windows publisher, including insert, update and delete. A listening-only page is a UI precaution, not API-level authorization isolation. This is accepted, not hidden; see section 5.
- Provider limits and prices change; the figures above were read from the official pages on 2026-11-19 and must be re-checked at decision time. The Vercel Hobby non-commercial wording was not fully retrievable from the official page.
- Signed URLs are bearer URLs and cannot be revoked one by one; only a key rotation revokes them all (and the CDN cache may keep serving a copy until purged). Short expiry is the main control.
- `verify` checks for links with `lstat` and then confirms the real path stays inside the package, but a person who can already write into the package folder could still swap a file between the check and the read. The package folder is trusted local storage, not a defence against a hostile local user.
- `approvals.json` is a plain local file, not a signed record: anyone who can edit it can edit what counts as approved. It protects against mistakes, not against an attacker on your PC.
- The export hashes and copies each MP3 (a few MB each). That is fine now; a very large library would make `list` slower.
- The tool lists episodes with the same `listLessons()` the app calls on every library view. That call can refresh cached statistics in `index.json` (existing behaviour, not new); approving, revoking and exporting add no other change to the library.

## Using the offline tool (Windows PowerShell)

```powershell
npm run publication -- list
npm run publication -- approve <episode-id> --note "first listening copy"
npm run publication -- export --out runtime\publication\first-package
npm run publication -- verify runtime\publication\first-package
npm run publication -- revoke <episode-id>
```

Nothing is uploaded. Use `LIBRARY_ROOT` (see [RUSSIAN_CREATION_UX.md](RUSSIAN_CREATION_UX.md)) and `PUBLICATION_ROOT` to try it on
a throw-away library first.

### Acceptance without touching your real episodes

```powershell
$tmp = Join-Path $env:TEMP 'pub-accept'
$env:LIBRARY_ROOT = "$tmp\library"      # an empty, isolated library
npm run publication -- list              # "The library has no episodes."
node --test tests/generation/publication-package.test.js
Remove-Item Env:LIBRARY_ROOT
```

The tests build synthetic episodes (real-speech and mock) in a temporary folder and check: only study-ready episodes can be approved,
the library is byte-for-byte unchanged, no request is attempted, no private field is exported, a changed recording needs a new approval,
unsafe output folders are refused, and a failed export leaves nothing behind.
