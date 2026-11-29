# Cloud library architecture assessment

Date: 2026-11-29

Issue: #83

Status: product and architecture recommendation only. No migration, schema, production code,
`.env`, cloud write, deployment or removal of local episodes is authorized by this document.

## Executive recommendation

Do not adopt a cloud-canonical library in the next change. The owner should choose between
the three genuinely different options below.

The current working default is **option A**, but this document does not approve it as the
final decision. A needs only the existing backup gate; option C is the substantive future
architecture if cross-device automatic availability is desired. It is not the same as A:

```text
A: local originals are canonical; cloud has an owner-approved listening subset.
B: Supabase is canonical; no durable private local library or editable cache.
C: Supabase is canonical for the private catalog and full private packages; Windows keeps
   an encrypted/temporary pending-upload spool and bounded read cache, not a second editable
   library.
```

Private source inputs, prompts and original recordings must not leave Windows merely because
an episode was saved. Under C they leave only after an explicit owner action to save/upload
the private package. iPhone visibility remains separate: a private package is not automatically
visible on iPhone. Visibility becomes explicit publication of the listener allow-list and text.

## What exists in the repository

### Local library

The library root is isolated by `LIBRARY_ROOT` or defaults to `runtime/library`. It contains
`index.json`, episode folders and, after a regeneration, complete version directories with
small pointer metadata:

- `generation-result.json`
- `audio.mp3`
- `sync.json`
- `script.txt`
- `metadata.json`
- `settings.json`
- `diagnostics.json`
- `validation-meta.json`
- `study.json`
- `source-inputs/manifest.json` and original source images

`source-inputs` is optional. Packages created before that feature may not contain the original
request text or images. A migration inventory must therefore distinguish "feature not used",
"source inputs absent" and "manifest present but unreadable" instead of assuming every
episode has the same package shape.

The implementation stages a package and renames it before updating the index. Regeneration
stages a complete version, switches a pointer and index together, and retains only the
previous version. `restorePreviousLessonVersion` switches them back, so restore is a package
operation rather than a regenerate operation.

Notable limits:

- `index.json` and the package folder are separate writes. The code reduces the window and
  rolls back pointers on index failure, but it is not a transaction across all disk files.
- A hard local delete removes all versions and source inputs for that episode.
- Runtime artifacts are separate, request-scoped and TTL-cleaned. They are not durable
  originals.
- Draft state is not a separate persisted lifecycle today. A successful generation and library
  save creates a saved episode; an artifact may exist before saving; a failed save or
  generation remains separate from the durable library.
- Separate git worktrees can carry different checkouts, `.env` values and relative paths.
  The library and configuration are outside the checkout only when the operator explicitly
  chooses an absolute `LIBRARY_ROOT` or another data root. Supabase does not repair missing
  Azure/Supabase secrets, contradictory runtime modes or a wrong process working directory.

### Worktrees, configuration and data

A cloud migration must not treat a repository checkout as a data root. Configuration,
credentials and real data need to stay outside the worktree, with:

- an explicit absolute `LIBRARY_ROOT`;
- an explicit backup and publication root;
- startup checks that reject relative or checkout-local data paths;
- no provider secret or password copied into versioned files;
- an inventory that records which worktree owns a running server.

Moving episodes to Supabase changes data availability, but it does not solve an app that
cannot start because `.env` is missing or contradicts `APP_MODE`. A cloud-only design still
needs local secret recovery and startup diagnostics.

### Publication and cloud

The cloud currently stores:

- allow-listed listener metadata in `public.episodes`;
- MP3 bytes in the private `listening-audio` Storage bucket;
- listener text and verified timings in `public.episode_transcripts`, keyed by episode and
  audio revision.

The publisher exports and validates a package, creates a plan, re-checks the local library and
approval immediately before apply, uploads and reads back MP3 bytes, switches the catalog
revision, and verifies the result. It retains old audio objects for later explicit garbage
collection and removes superseded text only after the catalog revision changes.

Unpublish removes the catalog row first, then text and Storage objects only after re-checking
that no row points at the object. An interrupted removal can leave orphaned objects and is
recoverable through a one-episode residue check.

The cloud text is allow-listed and revision-specific. It is not a backup of:

- source inputs or original images;
- prompts or requested text retained in source-inputs;
- the full generated script package;
- settings, diagnostics, study metadata or previous versions;
- the MP3 in every local revision.

### Identity and security

The stable local episode UUID is used as the published episode id. The MP3 revision is the
first 16 hex characters of its SHA-256. An approval binds a revision and allow-listed listener
metadata. New revisions require reapproval.

RLS is owner-only for the current account. Both Windows and iPhone use the same Auth identity,
and therefore have the same API permissions. The read-only phone UI is not API-level
isolation. Desktop publication endpoints also use loopback, Host, Origin, JSON and a per-run
token, but `/api/publish/*` is not a substitute for the protection of a private owner session.

## Observed implementation versus proposed design

The following behaviors are observed in the repository, not future requirements:

- `resolveLibraryRoot()` in `server/generation/libraryStore.js:112-123` chooses an explicit
  library root, then `LIBRARY_ROOT`, then `runtime/library`.
- `saveLessonPackage()` in `server/generation/libraryStore.js:1378-1508` writes a staged
  complete package, renames it, then updates `index.json`.
- `replaceLessonPackage()` in `server/generation/libraryStore.js:1679-1767` stages a complete
  version, switches it, retains the previous version and removes unreferenced versions.
- `restorePreviousLessonVersion()` in `server/generation/libraryStore.js:1768-1825` swaps
  active/previous pointers without regenerating.
- `resolvePublicationRoot()` in `server/publication/approvalStore.js:48-58` places approvals
  beside the resolved library or under `PUBLICATION_ROOT`.
- `executeSync()` and `executeUnpublish()` in `server/cloudPublish/apply.js:99-270` verify
  bytes, switch or insert publication rows, remove superseded text and re-check residue.
- `readBack()` in `server/cloudPublish/apply.js:31-39` re-checks size and SHA-256 after upload.
- `assertUnreferenced()` in `server/cloudPublish/apply.js:215-220` refuses object removal if
  any live catalog row still points at it.
- RLS in `supabase/migrations/20261120000100_private_catalog.sql`,
  `20261120000200_owner_write.sql` and `20261121000100_episode_transcripts.sql` permits
  catalog, Storage and text operations only for the owner through the shared identity.

The following are design proposals and are not implemented: cloud canonical full packages,
cloud draft operations, operation IDs, pending upload spool, bounded private cache, cross-device
automatic private availability, backup/export/restore tooling and cloud cutover reconciliation.

## Architecture comparison

| Area | A: local-first + explicit publish | B: cloud-only, no durable local cache | C: cloud canonical catalog/full package |
| --- | --- | --- | --- |
| Canonical source | Local complete library and index | Supabase DB, metadata and original blobs | Supabase private catalog + full private packages |
| Create/save | Generate and stage locally, then save the complete package locally | Generate and save online; no offline saved state | Upload generation package after save intent; explicit private-package commit |
| Automatic iPhone availability | No: owner uses the existing explicit publish action | Yes only according to visibility rule, but no separate publication should be assumed | Saved private package is not necessarily visible; owner-approved listener revision can publish automatically |
| Rename | Update local index/package metadata | Update cloud record | Update cloud record; reconcile cache and listener approval |
| Regenerate | Complete local version staged, pointer switched, previous retained | Cloud operation creates expected revision, then verifies blobs | Local pending spool can stage; Supabase expected revision and immutable blob commit |
| Rollback | Restore previous retained package locally | Restore prior cloud revision with cloud backup | Restore cloud previous revision and reconcile cache/spool |
| Delete | Hard local delete | Delete cloud package explicitly | Delete cloud package explicitly; revoke or remove iPhone visibility in separate stated operation |
| Sign-out | Library remains locally usable | No private library access unless a documented online/offline queue exists | Cache/private sources must expire or lock; pending UI remains recoverable but not private |
| Network requirements | Supabase needed only for status/publication; live providers need provider network | Supabase and provider network are required for normal work | Supabase and provider network for sync/save; bounded cache may support local listening |
| Supabase outage | Generation and local listening continue where live providers/mock permit | No normal create/read/save semantics unless online | Saved cloud state stays readable from verified cache only; writes become pending |
| Upload retry | Existing publication retries stable revision and plan | Retried package operation needs stable operation ID | Same operation/expected revision can resume without repeating AI or TTS |
| Pending state | Artifact/package and publication state are separate | Cloud `draft/generating/pending_upload/committed` | Pending spool states and iPhone visibility are separate |
| Cache authority | Local library is authoritative; runtime artifacts are not | Cache forbidden unless explicitly bounded and non-authoritative | Verified read cache only; it may not resolve conflicts or edit |
| Disk loss | Independent restore required | Provider owns catalog; independent original export still required | Pending spool loss may leave cloud pending work; complete packages/operations must support recovery |
| Privacy | Private originals stay local | Highest exposure; private originals enter Supabase | Private originals enter Supabase only after explicit package upload; RLS and encryption remain required |
| Migration | Add backup/restore; preserve existing UX | Replace storage; high rewrite/risk | Shadow, upload, reconcile, cutover and rollback; more implementation than A |
| Vendor lock-in | Low for private library | High | Medium/high; cloud catalog and packages are the canonical private data |

## Lifecycle assessment

### Candidate states

A future cloud-backed implementation needs an explicit lifecycle rather than an inferred
HTTP success:

```text
draft
generating
artifact_ready
validating
private_save_staging
private_save_pending
private_saved
listener_visible_pending
listener_visible
failed
retryable
orphan_check_required
```

The visible library state should distinguish at least:

- generation not started or cancelled;
- generation in progress;
- provider/model/audio/validation failure;
- artifacts produced but library save failed;
- complete local save succeeded;
- publication waiting, uploading or interrupted;
- published;
- publication failed with residue.

For option C, the private catalog and full-package commit authority is ordered as follows:

1. local generation is staging only;
2. the owner approves private-package upload, creating a stable operation ID and an expected
   immutable revision;
3. complete immutable blobs and the package manifest are uploaded or reused;
4. read-back verifies every hash and byte count;
5. the private catalog switches to the new package revision only after verification;
6. iPhone listener visibility remains a separate approval/publication operation.

The authoritative pre-commit object is neither "the most recently written file on disk" nor
"the latest row written by a retried request". It is the package manifest for the operation
ID and expected revision. The catalog switch is an atomic pointer update after read-back, not
the source of truth for the blobs. A retried operation resumes by operation ID and
expected revision; it must not run AI or TTS again. Conflicts between a Windows edit and a
cloud change require a visible conflict record and owner resolution.

### Supabase unavailable

There are two separate outage cases:

- **Supabase only unavailable, provider network reachable:** option A can generate and save
  locally, play locally and keep cloud status `unknown`; publication must make no mutation
  until the cloud is reachable. Mock generation can also work. Option C can generate and stage
  a private package in the pending spool, but it may not claim cloud commit or iPhone visibility.
  B cannot normally commit a generation without its cloud connection.
- **Fully internet/provider unavailable:** mock generation and saved local playback may work,
  but live model or Azure Speech generation cannot. This is not an "offline generation"
  feature and no Azure or model call is assumed by this assessment.

Provider behavior is separate from Supabase behavior. The observed app starts in a configured
mode and performs library saves after provider generation; see `server/index.js`,
`server/generation/generateLessonService.js` and `saveLessonPackage()` in
`server/generation/libraryStore.js`. Live provider calls are not repository evidence of
successful generation under an internet outage.

In C, auth expiry or sign-out must invalidate private cache access, pause cloud mutation and
leave only UI state that does not expose source text or source inputs. A cached MP3 that remains
available for normal local playback must be explicitly bounded, encrypted if the disk policy
requires it, and deleted or locked when owner access policy requires. Auth expiry must not turn
the cache into a second editable library.

### Unfinished generation

Generation is not an episode package until validation and package save complete.
Any partial provider response or partially written artifact is staging only and must expire
or be cleaned. No cloud catalog row should be created before MP3, sync and text pass local
validation.

### Save and repeat retry

Local save should use an idempotency key based on the generation request. Repeating after a
process restart must not create a duplicate episode.

Cloud publication already retries through stable episode ids, revision hashes and plan
freshness. A future full-library sync needs the same primitives:

- stable episode id;
- immutable revision id;
- content hashes for every original blob and manifest;
- operation/job id;
- state machine for upload, index update and verification;
- precondition before switch or delete.

For C specifically, the cache and spool must have independent rules:

- the spool is retryable upload state, encrypted or otherwise protected if it contains private
  source inputs, and not counted as an editable library;
- the read cache is invalidated on sign-out or auth expiry and by expected revision/hash;
- cache hits must not be treated as proof of a cloud commit;
- loss of the Windows disk while an upload is pending leaves a recoverable operation only if
  Supabase objects/catalog or a separate backup preserve enough state to reconcile it;
- orphaned cloud objects are reported, never garbage-collected by an automatic run;
- delete and regenerate conflicts display both revisions and require an owner decision.

## Atomicity and consistency

The complete atom is more than MP3 bytes:

```text
episode id
active revision
MP3 bytes + SHA-256
script/transcript
sync timings
metadata/approval
study/source hints
source inputs
previous revision pointer
cloud row/object/text
```

Minimum invariants:

1. Never point a catalog row at an object that has not been read back and hash-checked.
2. Never replace the active cloud row until the new revision and text are verified.
3. Never remove an old local or cloud revision while a listener or local player may be
   using it.
4. Never delete source originals until a separately verified backup exists.
5. Never infer a restored package from a partial MP3 or metadata directory.
6. Delete text and audio only after catalog and ownership preconditions pass.

The current publisher implements many of these invariants for the published surface. They
are not yet present across the entire private source package.

## Backup and restore

No backup or restore implementation is claimed by this assessment. The current repository
has no tested end-to-end offline backup/restore drill. It has only local package and revision
operations, plus publication provenance.

A backup gate must require:

1. quiesce generation, save, regenerate, delete and restore writes; if quiescing is too broad,
   use a verified generation/version fence and abort the snapshot if `index.json`, an active
   pointer or package inventory changes during export;
2. resolve and record the absolute library, artifact, publication and study-context roots used
   by each worktree; never assume `runtime/library` or copy a checkout-relative path;
3. inventory every index entry, initial package, version package, active/previous pointer,
   source-input manifest and optional source image, study file, approval and publication
   metadata;
4. hash every manifest, index, JSON/text file and MP3 with byte counts and SHA-256; version and
   revision hashes must match the package they claim;
5. verify referential integrity: every active/previous pointer exists, every approval revision
   exists, every package has only allowed fields/paths, and no link or junction escapes the
   snapshot;
6. write the manifest last and persist it with a snapshot id, timestamp and UTC clock;
7. copy to an independent encrypted destination with an explicit retention policy and offline
   access control; never use only the repository worktree or runtime folder;
8. restore to a disposable absolute root with no original root or Supabase availability.

Restore procedure:

1. Restore a recent backup to a disposable folder.
2. Verify the outer manifest and every nested package entry, byte count and SHA-256.
3. Reject links, junctions or paths outside the restored snapshot.
4. Verify referential integrity for all active/previous pointers and approvals.
5. Play at least one MP3, reuse source inputs, regenerate or stage a disposable replacement,
   and run a rollback to the previous revision.
6. Start the app with an isolated absolute `LIBRARY_ROOT`, `ARTIFACT_ROOT`,
   `STUDY_CONTEXT_PATH` and `PUBLICATION_ROOT`.
7. Compare the restored inventory with the manifest and record missing or extra files.
8. Only after restore UAT is accepted, document RPO and switch the normal root.

Reasonable default assumptions, not approved settings: 24-hour RPO, 4-hour RTO, weekly
encrypted full backup, and restore UAT at least monthly. A user who creates or imports several
times per day may require a shorter RPO and an operation checkpoint; PITR should be priced
only after the exact database and revision-write volume is known.

For option C, the snapshot additionally includes the DB export or logical catalog manifest,
Storage originals, every private source-input object, package/revision manifest, pending
operations/spool metadata and the iPhone visibility state. Supabase database backups do not
include Storage objects. Cloud and local snapshots must use a common snapshot clock and
operation/revision fence.

After a cloud cutover, rollback must reconcile packages and revisions created or changed in
cloud-authoritative operation. It cannot simply restore stale local files. Minimum rollback
inputs are a cloud export, a local cache/spool inventory, cloud post-cutover change list and
the backup snapshot hash; a merge or owner conflict list is required before normal writes
resume.

Supabase official documentation currently recommends regular `db dump` exports for Free-tier
projects and notes that database backups do not include Storage objects. Pro and higher plans
have scheduled database backups, with PITR as a paid add-on. The current cloud schema also
contains no original source-input package, full script or previous revisions.

## Data privacy and RLS

Cloud-only is the riskiest privacy boundary because every private original, image and source
text would move to the cloud.

Under an owner-approved cloud-canonical option C, the private boundary would separate:

- private full packages and source inputs in cloud private storage under explicit package
  upload authority;
- listener title, study, duration and allow-listed fields in `episodes`;
- revision-matched allow-listed text in `episode_transcripts`;
- no source-input paths, prompts, provider configuration or diagnostics in the listener
  catalog.

RLS must remain owner-only. A read-only iPhone screen is not a security guarantee; any
owner session can call the same APIs. Windows and iPhone currently share one identity. A
second publisher/reader identity would reduce UI confusion but would not remove the need for
explicit RLS and secret handling.

## Cost assumptions

The official Supabase pricing page, viewed on 2026-11-29, states:

- Free: from $0/month, 500 MB database, 1 GB file storage, 5 GB bandwidth and 5 GB cached
  bandwidth, 2 active projects; inactive free projects may be paused after one week;
- Pro: from $25/month, 100 GB file storage included, 250 GB egress and 250 GB cached
  egress, 8 GB database disk included, Micro compute $10/month with $10 in compute credit;
- file storage beyond included quota is $0.0213 per GB/month;
- database storage beyond 8 GB is $0.125 per GB/month;
- egress beyond included quota is $0.09 per GB and cached egress $0.03 per GB;
- PITR is $100/month per 7 days of retention.

Vercel's Hobby plan is presented as free and includes monthly quotas, but listener audio
egress is mainly Supabase Storage/CDN rather than static listener hosting.

Azure model and speech cost is provider usage, not a cloud-library cost. It remains variable
and should be measured per episode. Azure pricing pages are dynamic and require the exact
model/deployment/region to calculate a real monthly bill.

Scenario-based planning assumptions:

- 100 active episodes, 3 MB MP3 each;
- 10 listens per episode per month;
- 50 new episodes or revised MP3 uploads per month;
- 500 MB average private package/source set, with 100 MB per package set as a lower-bound
  storage case and 20 MB per active MP3 package as a revised-MP3 case;
- cached delivery is uncertain; the monthly formula is conservative and not a Supabase quote.

Monthly audio egress estimate:

```text
egress = listens × MP3 size × (1 - cache-hit fraction)
```

Example: 100 episodes × 10 listens × 3 MB = 3,000 MB = 3 GB gross transfer.
With a 50% cache hit, 1.5 GB is not an exact Supabase uncached-egress charge because CDN
cache classification is service/accounting dependent, but this is the lower-bound scenario
for the formula.

| Monthly use | Storage in active MP3 only | Gross MP3 transfer | Free quota result | Planning breakpoint |
| --- | ---: | ---: | --- | --- |
| 100 episodes, 10 listens | 300 MB | 3 GB | Within 10 GB gross, subject to cache split | cache/CDN and repeat-listening assumptions determine the break-even |
| 100 episodes, 20 listens | 300 MB | 6 GB | Within 10 GB gross | repeat-listening growth can still stay under gross quota |
| 500 episodes, 10 listens | 1.5 GB | 15 GB | Exceeds 10 GB gross | between Free and Pro storage/egress limits |
| 1,000 episodes, 10 listens | 3 GB | 30 GB | Exceeds 10 GB gross | paid egress/storage likely required |

These figures exclude source package uploads, retained revisions, database/text size,
retries and failed uploads. Under A the cloud initially stores the published subset, so
private source-package size does not consume Supabase Storage unless owners later publish
source content. Under C it is added:

| Private package estimate | 100 episodes | 500 episodes | 1,000 episodes |
| --- | ---: | ---: | ---: |
| 100 MB/package set, no retained duplicate | 10 GB | 50 GB | 100 GB |
| 500 MB/package set, no retained duplicate | 50 GB | 250 GB | 500 GB |

Each additional retained revision adds another complete blob/package set. C is likely to
exceed 1 GB even for a modest library once source inputs and revisions are included, and
egress must include initial upload plus every restore/download, not only iPhone playback.
The break-even between A and C is therefore driven by private-package storage and revision
retention, while iPhone replay is the predictable listener egress driver.

A safe result should add dashboard alerts for:

- Storage usage;
- database size;
- egress and cached egress;
- monthly MAU/Auth usage;
- orphaned revisions and objects;
- failed publication/retry counts.

Official sources:

- [Supabase pricing](https://supabase.com/pricing)
- [Supabase bandwidth](https://supabase.com/docs/guides/storage/serving/bandwidth)
- [Supabase database size](https://supabase.com/docs/guides/platform/database-size)
- [Supabase backup and restore](https://supabase.com/docs/guides/platform/backups)
- [Vercel Hobby plan](https://vercel.com/docs/plans/hobby)
- [Azure Speech pricing](https://azure.microsoft.com/en-us/pricing/details/speech/)
- [Azure OpenAI pricing](https://azure.microsoft.com/en-us/pricing/details/azure-openai/)

Prices and plan limits change. Re-check official pages before approving a paid migration.

## Migration plan

### Phase 0: approve and inventory

- Approve which of A, B or C is the actual product direction.
- Produce a read-only inventory of library folders, index entries, source inputs, revisions,
  approvals and MP3 SHA-256 values.
- Confirm there is no active parallel generation or worktree using the library.
- Decide a backup destination outside `runtime/library`.

No cloud write occurs in this phase.

### Phase 1: backup UAT

- Add a backup/export tool that writes a manifest and original bytes.
- Restore to a disposable `LIBRARY_ROOT`.
- Verify hashes, active and previous revisions, source inputs and playback.
- Document RPO and RTO decisions.
- Keep all originals.

### Phase 2: cloud contract, if approved separately

- Define a full-library cloud table/object schema and lifecycle.
- Distinguish drafts, failed generations, saved originals and published revisions.
- Define RLS and operation authorization.
- Add idempotency and reconciliation.
- Keep the existing listener and publication paths working.

Do not reuse `public.episodes` as the full-library source. It is intentionally an allow-listed
listener catalog.

### Phase 3: migration shadow and reconciliation

- Export a batch of approved local packages.
- Upload/copy only with explicit per-episode approval.
- Compare cloud metadata, hashes and source-input manifests.
- Produce an unresolved/incomplete report.
- Do not delete, rename or clear a local episode.

### Phase 4: dual-read UAT

- Read from local and cloud implementations behind a feature flag.
- Compare library listings and exact package hashes.
- Test Supabase outage, partial upload, retry, duplicate upload and stale plans.
- Test iPhone and Windows signed-in sessions.
- No automatic deletion or cleanup.

### Phase 5: owner cutover

- Quiesce generation/save/regenerate/delete for the cutover or use a verified generation/version
  fence; abort if index or pointers change.
- Run reconciliation and a restore drill against the absolute roots recorded in the inventory.
- Preserve the migration export and every operation ID.
- Publish or set the cloud source of truth only after owner acceptance.
- Keep local originals and the independent backup read-only during the first rollback window.
- Do not enable automatic cloud-only login.
- For C, reconcile cloud-created revisions against local pending cache/spool and backup; no
  cloud-created package may be discarded because a stale local index appeared newer.

### Rollback

Rollback does not mean deleting cloud data or local originals and cannot simply copy stale
local files back over a cloud authoritative state. It means:

1. disable the cloud canonical feature flag;
2. stop writes and freeze pending operations;
3. restore Windows to the last verified backup or a reconciled local snapshot;
4. retain the last verified local backup and cloud snapshot;
5. export every cloud package/revision created or changed after cutover;
6. build a change list and compare package hashes, source inputs, approvals and visibility;
7. reconcile each change as keep-cloud, restore-backup or owner conflict; never auto-delete;
8. resume local reads only after referential integrity and restore UAT checks pass;
9. continue the existing one-action publisher for option A or a separate tested listener
   publication flow for C.

Deletion of originals or cloud backups requires separate explicit owner approval.

## Open questions for the owner

1. Is the intended future source Supabase for all private originals, or only for published
   episodes and a reconciled catalog?
2. What maximum library size and monthly cost is acceptable?
3. How many generations may run per month, and which provider/model/Speech region is used?
4. What RPO and RTO are required, for example 24 hours vs 2 hours?
5. Should the cloud hold full source inputs and prompts, or only an external backup hash and
   not the private source?
6. Should the local library remain usable after sign-out and Supabase outage?
7. How should a local rename/delete/revision conflict with a cloud row be resolved?
8. Is a second publisher-only identity or separate reader identity worth the migration and
   operational cost?
9. Where will independent, encrypted backups live, and how often is restore UAT run?
10. Which cloud and app states require owner confirmation before a destructive cleanup?

## Recommendation gates

Proceed to implementation only if all of these are true:

- the owner approves a distinct source-of-truth decision among A, B and C;
- independent backup and restore UAT are designed and pass;
- full source-input privacy requirements are written;
- cloud draft/generation lifecycle and idempotency are specified;
- cost alerts and billing limits are agreed;
- RLS and Windows/iPhone session expectations are reapproved;
- migration has a tested rollback and no automatic original deletion.
