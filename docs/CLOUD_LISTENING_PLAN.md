# Cloud listening, stage 1: private publishing contract and iPhone playback plan

Issue #39. **Nothing in this document is deployed.** No account, project, bucket, credential,
upload or cost exists. This stage delivers (1) a written, reviewable architecture and (2) a small
offline slice that proves the *publication boundary* locally. The next stage starts only after the
owner approves the provider and any account or payment step (see
[Decisions for the owner](#decisions-for-the-owner)).

Labels used below: **Implemented** (in this PR, tested), **Proposed** (a design, not built),
**Needs approval** (an owner decision first).

## 1. What the application is today (traced, not assumed)

| Piece | How it works now | Source |
| --- | --- | --- |
| Server | One long-running Node `http` process. It reads and writes the local disk and runs generations that take minutes and stream progress. | `server/index.js` |
| Library | `runtime/library/index.json` plus one folder per episode id (UUID). Each package: `audio.mp3`, `sync.json`, `script.txt`, `generation-result.json`, `diagnostics.json`, `study.json`, and `source-inputs/` (the request, **possibly including the owner's textbook images**). Later versions live under `versions/<id>/`, `package-versions.json` names the active one. | `server/generation/libraryStore.js` |
| Listener metadata | `GET /api/library/episodes`: lean records built from the index only. `studyReady` is true only when the recorded speech mode is real **and** generation was not mock. Topic tags are what was *requested* (`requestedTopicIds`), never proven coverage. | `libraryEpisodeView.js`, [REAL_LIBRARY_METADATA.md](REAL_LIBRARY_METADATA.md) |
| Media | `GET\|HEAD /api/library/lessons/:id/audio` streams the active MP3 with `Accept-Ranges` and `206`/`416`. Separate `/artifacts/<requestId>/lesson.mp3` URLs are short-lived (TTL) and are **not** a publishing source. | `server/index.js` |
| Player | Plain-DOM static app, one `<audio>` element, real `ended`/`timeupdate` events. Resume, queue, listened marks and speed live in `localStorage` (`learningApp.v1`). | `prototype/app/`, [LEARNING_APP.md](LEARNING_APP.md) |
| Matching | Pure, environment-neutral functions in `prototype/scripts/topic-matching.js`, run on the server today and loadable in a browser. | |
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
| Cost (small personal use) | Free tier is probably enough (see [cost checklist](#cost-checklist)), but free projects **pause after about a week of inactivity**. Pro is about 25 USD a month. | R2 has a free storage allowance and no egress fees (recalled, not re-verified). Access is free for a few users. Likely the cheapest, but not zero effort. |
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
- **No public bucket, no public listing, no directory browsing.** Media is reachable only through a
  short-lived signed URL requested by the signed-in owner.
- **Only approved, study-ready, real-speech episodes ever leave the desktop** (section 5).
- **The cloud copy is disposable.** The desktop library stays the source of truth; the cloud can be
  rebuilt from a package.
- The grammar catalog is derived from textbook contents. On a public static host it would be world
  readable, so it is served **after login** (from the table or private storage), not as a public file.

## 4. Catalog vs media vs client state (Proposed)

| Kind | Where | Content |
| --- | --- | --- |
| **Catalog** (small, queryable) | Cloud table `episodes`, one row per published episode | id, revision, title, goal, intent, lesson number, requested topic ids, duration, created date, audio path/bytes/hash. The same shape as one manifest entry (section 6). |
| **Media** (large, immutable) | Private bucket, path `episodes/<id>/<revision>.mp3` | The MP3 only. The path contains the content revision, so an object never changes after upload. |
| **Client state** (per device) | The browser's `localStorage` on each device | Resume position, queue, listened marks, speed. **First version stays browser-local**, exactly like today. Desktop and iPhone will disagree about progress until an optional later phase. |

Matching ("exact" and "partial" topics) runs in the client with the existing shared module over the
catalog rows. The phone's *current lesson* needs a home: v1 proposal is a local setting on the phone,
defaulting to the lesson of the newest published episode (decision D5).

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
approved             approved for exactly this recording
needs_reapproval     the recording changed since approval (regenerated or another version restored)
```

- **Stable id**: the local episode UUID is the published id. It survives renames, favourite changes and regeneration.
- **Revision**: the first 16 hex characters of the MP3's SHA-256. An approval names a revision. A
  regenerated or restored recording has a different revision, so it is **not** exported until you
  approve it again; restoring the approved version makes it qualify again without a new decision.
- **Where approvals live**: `runtime/publication/approvals.json` (next to the library, or
  `PUBLICATION_ROOT`). Approving, revoking and exporting never change the library.
- **Export** writes a package folder: `manifest.json` plus `audio/<id>-<revision>.mp3`. The manifest is
  built from an allow-list (section 6). The folder must be new or empty and not overlap the library.
  A failed export is rolled back; the manifest is written last, so a folder with a manifest is complete.
- **Verify** re-checks any package folder (schema, allowed fields, sizes, hashes, stray files). A future
  uploader must run it first.

### Proposed (stage 2c, a future uploader)

A package is a **snapshot of the published set**. Syncing a snapshot to the cloud is a diff:

| Situation | Action, in this order (so a failure never leaves a dangling row) |
| --- | --- |
| New episode | upload the MP3, verify size and hash, then insert the catalog row |
| New revision of a published episode (republish) | upload the new MP3, update the row to point at it, then delete the old object after a grace period |
| Episode in the cloud but not in the snapshot (unpublish, or revoked) | delete the row, then delete the object |
| Interrupted run | safe to run again: object paths are content-addressed, steps are idempotent, leftovers (objects without a row) are cleaned on the next run |
| Empty snapshot | refused unless explicitly confirmed, so a mistake cannot wipe the cloud |

Deleting an episode locally never deletes it in the cloud by itself; revoke it and sync a new snapshot.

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

**Deliberately absent**: source inputs and images, the transcript/script and generation result, diagnostics, request ids,
speech/generation modes, play counts, favourites, local file paths, settings, and any secret. Tests scan every file
of a package for those. Topic tags keep the honesty rule: they say what was *requested*, not proven coverage.

## 7. Staged plan (Proposed)

| Stage | Scope | Gate |
| --- | --- | --- |
| **1 (this PR)** | Design, offline approval/export/verify tool, tests | Owner reviews |
| **2a** | Owner approves provider, plan (free or Pro), account owner and payment method | **Owner decision** |
| **2b** | Create the project by hand: Auth with sign-ups off, private bucket, `episodes` table, RLS. **Prove with curl** that a signed URL answers `Range` with `206`, and that an anonymous request gets `401/403` | Owner approves creating resources |
| **2c** | Desktop uploader (snapshot diff above), dry-run by default, owner login, never a master key | Owner approves the first real upload (one episode) |
| **2d** | Static PWA: login, catalog, matching, `<audio>` with a signed URL (refreshed on error), local resume/queue, Media Session, manifest and icon | Real iPhone acceptance |
| **3** | Optional: cross-device resume/queue sync (tiny table), cached/offline listening, quality work | Separate decision |
| **#30** | Phone generation | Explicitly later |

## 8. Privacy and security checklist (for stage 2)

- [ ] Sign-ups disabled; exactly one account; strong password or passkey; e-mail confirmation on.
- [ ] Bucket private; no public policy; no list permission for anonymous or other users.
- [ ] RLS on every table and on storage objects, tested with a second throw-away user (must see nothing).
- [ ] Signed URLs expire (design for a listening session: long enough for one walk, refreshed when the player gets an error); never written to logs or the URL bar.
- [ ] No Azure/model/service-role/uploader secret in the static site, its build output or its repository.
- [ ] Desktop uploader reads its login from an OS-protected store or a prompt, never from the repository or `.env` of this repo without approval.
- [ ] Content Security Policy and no third-party scripts on the listening site.
- [ ] Only packages that pass `publication verify` are uploaded; only the allow-listed fields leave the desktop.
- [ ] The catalog is served after login, not as a public static file.
- [ ] A written restore path: rebuild everything from the desktop library and a package.
- [ ] Revoke and delete path rehearsed on a throw-away episode first.

## Cost checklist

Figures are from secondary sources read on 2026-11-19 and **conflict** (Supabase free egress was quoted as 2 GB and as 5 GB a
month); re-check the official pricing pages before deciding.

- [ ] Sizing: one episode is about 2 MB (the sample in this library is 2.1 MB), so 1 GB of storage is roughly 480 episodes, and
      a few GB of monthly transfer is roughly 1000 or more plays. A seek can re-request bytes, so assume a margin.
- [ ] Supabase Free: about 1 GB storage, two projects, and **projects pause after about 7 days of inactivity** (restore from the dashboard). Pro is about 25 USD/month.
- [ ] Vercel Hobby is for personal, non-commercial use; this site qualifies, but confirm the current terms.
- [ ] A spend limit or no card attached on the free plans; a calendar reminder to check usage after the first month.
- [ ] A custom domain is optional and has its own yearly cost.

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
| D1 | Provider: A (Vercel + Supabase) or B (Cloudflare) | A |
| D2 | Free plan (may pause) or Pro | Start free, accept restoring from the dashboard; move to Pro if it pauses |
| D3 | Sign-in method | E-mail magic link or password with sign-ups off |
| D4 | How the desktop uploads | Your own login session with RLS, not a service-role key |
| D5 | Where the phone gets its "current lesson" | A local setting, defaulting to the newest published lesson |
| D6 | Publish transcripts too | No for v1 (audio and tags only) |
| D7 | Old revisions after republishing | Delete after a short grace period |
| D8 | Who owns the account and pays, and which region | Owner's own account; a region close to you |
| D9 | Approval stays a CLI step, or gets a button in the desktop app | CLI for now |

## Known gaps and risks

- Real iPhone behaviour (background audio, lock screen, Range through Supabase signed URLs) is **unproven**; only stage 2b/2d can prove it.
- Provider limits and prices change; the figures above are not verified against the official pages.
- Approvals bind to the audio bytes only. A title or topic-tag edit after approval is picked up by the next export without a new decision (the sound did not change). Say so if you prefer stricter.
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
