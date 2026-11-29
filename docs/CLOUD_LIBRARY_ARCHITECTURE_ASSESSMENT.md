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
   a durable pending-upload spool until verified commit or explicit discard and a bounded,
   evictable read cache, not a second editable library.
```

Private source inputs, prompts and original recordings must not leave Windows merely because
an episode was saved. Under C1, explicit standing consent to named private data categories makes
save intent suffice for private sync, and a committed package becomes available on both owner
devices. Under C2, private commit and iPhone listener visibility remain separate; C2 may require
an explicit listener-publication action. Neither C1 nor C2 authorizes private upload before
standing policy consent. C1 and C2 are proposed alternatives, not an approved migration policy.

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
| Create/save | Generate and stage locally, then save the complete package locally | Generate and save online; no offline saved state | Upload a private package after save intent; commit authority is cloud; standing consent determines private sync |
| Automatic iPhone availability | No: owner uses the existing explicit publish action | No automatic rule may be assumed; define visibility separately | C1: private save/sync makes private data available to both owner devices after commit; C2: private save is separate from explicit iPhone listener publication |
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
2. the private-package operation is created from the save intent and the applicable policy:
   C1 authorizes private sync under prior standing consent; C2 may require a policy-specific
   private-package approval but keeps listener publication as a separate action;
3. complete immutable blobs and the package manifest are uploaded or reused;
4. read-back verifies every hash and byte count;
5. the private catalog switches to the new package revision only after verification;
6. iPhone listener visibility follows one of two proposed models:
   - **C1:** under standing owner consent for named private data categories, private save/sync
     commits the package and makes the private package available to both owner devices.
     No per-episode transfer confirmation is required after consent. Listener visibility,
     text/timing and public-looking listening features remain an optional private-only or
     explicit publication policy chosen in advance.
   - **C2:** private package commit is followed by a separate explicit listener-publication
     action. It preserves the current manual publication semantics but is an additional UX
     step, not the only technically plausible C design.

Neither model authorizes automatic upload before standing consent is set and understood.
Shared Auth means C1/C2 visibility flags are a UI and data-access policy, not API-level
isolation. A Windows or iPhone session holding the owner's identity can still call APIs
allowed by RLS.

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

- the spool is durable retryable upload state until verified cloud commit or explicit owner
  discard, encrypted or otherwise protected if it contains private source inputs, and not
  counted as an editable library. It is not a TTL/cache entry that may disappear by eviction;
- irrecoverable bytes before first cloud commit are a real loss risk. A design must copy those
  private package bytes to an independent backup or require the package to remain recoverable
  from the library before allowing spool-only eviction;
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
   snapshot. If an approval names a revision no longer present locally, report it as a stale
   exception and do not restore or promote that approval as valid;
6. write the manifest last and persist it with a snapshot id, timestamp and UTC clock;
7. copy to an independent encrypted destination with an explicit retention policy and offline
   access control; never use only the repository worktree or runtime folder;
8. restore to a disposable absolute root with no original root or Supabase availability.

Restore procedure:

1. Restore a recent backup to a disposable folder.
2. Verify the outer manifest and every nested package entry, byte count and SHA-256.
3. Reject links, junctions or paths outside the restored snapshot.
4. Verify referential integrity for all active/previous pointers and approvals.
5. Verify the actual restored MP3 bytes and hashes, play at least one restored recording,
   reuse restored source inputs and run a rollback to the retained previous revision on an
   isolated copy. Any replacement, regenerate or stage test added for UAT must use mock or
   synthetic fixtures only, with no paid or external-provider call.
6. Start the app with an isolated absolute `LIBRARY_ROOT`, `ARTIFACT_ROOT`,
   `STUDY_CONTEXT_PATH` and `PUBLICATION_ROOT`.
7. Compare the restored inventory with the manifest and record missing or extra files.
8. Only after restore UAT is accepted, document RPO and switch the normal root.

Reasonable default assumptions, not approved settings: 24-hour RPO, 4-hour RTO, weekly
encrypted full backup cannot satisfy 24-hour RPO. Use a daily verified full or incremental
snapshot for that target, or explicitly change the proposal to a 7-day RPO with the weekly
full backup alternative. A 24-hour RPO should retain a base snapshot plus daily incrementals,
with the same manifest, hash and generation/version-fence checks at each snapshot. Restore
uses the base plus ordered incrementals, verifies every entry again and must not write to the
normal library until the check passes.

A user who creates or imports several times per day may require a shorter RPO and an operation
checkpoint; PITR should be priced only after the exact database and revision-write volume is
known.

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

- Free: from $0/month, 500 MB database, 1 GB file storage, 5 GB uncached egress and 5 GB
  cached egress, 2 active projects; inactive free projects may be paused after one week;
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

- 3 MB MP3 per active episode;
- 100, 500 or 1,000 active episodes;
- 10 or 20 listens per episode per month;
- 5 MB, 10 MB or 30 MB of non-deduplicated package overhead for text, sync, metadata,
  and source images. The MP3 is one package blob and must not be counted twice when package
  and active-MP3 objects refer to the same immutable bytes;
- 100 MB or 500 MB package-overhead cases are exceptional stress, not the baseline;
- actual library size and cache behavior are unknown.

Monthly transfer is separate from Supabase cache accounting:

```text
gross transfer = listens × MP3 size × (1 - local cache hit fraction)
transferred cached = gross transfer × CDN cache hit fraction
transferred uncached = gross transfer × (1 - CDN cache hit fraction)
```

A local cache hit causes no network transfer. A CDN cache hit consumes cached egress.
Uploads are ingress, not egress, but read-back after upload is outgoing transfer.
Restore/download and CDN misses are also outgoing transfer.

For 100 episodes × 20 listens × 3 MB:

| Scenario | Gross transfer | CDN split | Free 5 GB cached / 5 GB uncached |
| --- | ---: | --- | --- |
| 0% local cache; 0% CDN hit | 6 GB | 0 GB cached / 6 GB uncached | Uncached quota exceeded |
| 0% local cache; 50% CDN hit | 6 GB | 3 GB cached / 3 GB uncached | Within both Free quotas |

The 3+3 split stays within the two independent Free counters, but it does not prove real
CDN behavior.

| Monthly use | Active MP3 storage | Gross MP3 transfer | Free quota implication |
| --- | ---: | ---: | --- |
| 100 episodes, 20 listens | 300 MB | 6 GB | 5 GB cached plus 5 GB uncached are independent; split decides |
| 500 episodes, 10 listens | 1.5 GB | 15 GB | Active MP3 storage exceeds 1 GB Free file storage; every 15 GB split necessarily exceeds at least one 5 GB egress counter |
| 1,000 episodes, 10 listens | 3 GB MP3 | 30 GB | 3 GB MP3 storage exceeds 1 GB Free file storage; 30 GB transfer likely needs paid egress |

Illustrative private-package totals for C without deduplication across retained revisions:

```text
total storage = N × (R + 1) × (3 MB MP3 + H MB package overhead)
```

Here `N` is episode count, `R` is retained previous-revision count and `H` is package overhead.
The active MP3 and package copy are not double-counted if they point at the same immutable
object.

| Package case | 100 episodes | 500 episodes | 1,000 episodes |
| --- | ---: | ---: | ---: |
| 5 MB overhead, 1 previous: no dedup | 1.6 GB | 8 GB | 16 GB |
| 10 MB overhead, 1 previous: no dedup | 2.6 GB | 13 GB | 26 GB |
| 30 MB overhead, 2 previous: no dedup | 9.9 GB | 49.5 GB | 99 GB |
| 100 MB exceptional, 1 previous: no dedup | 20.6 GB | 103 GB | 206 GB |
| 500 MB exceptional, 1 previous: no dedup | 100.6 GB | 503 GB | 1.006 TB |

These totals include distinct MP3 revision bytes and package overhead. If the same immutable
blob is stored once and package metadata points at it, deduct its repeated copy instead.
Database/text, retries and read-back remain additional usage.

Illustrative Free/Pro break-even, no real bill or cloud query:

- **A, 100 published episodes:** 300 MB active MP3 storage and 6 GB gross transfer can fit a
  $0/month Free plan only if the 5 GB cached and 5 GB uncached counters stay within quota.
  At 6 GB all uncached, Free is exceeded.
- **A, 500 published episodes:** 1.5 GB MP3 storage already exceeds 1 GB Free file storage.
  At 15 GB gross transfer, at least one 5 GB cached/uncached counter is exceeded. The first
  illustrative paid setup is a Pro project from $25/month before overage, with 100 GB file
  storage and 250 GB for each egress counter.
- **A, 1,000 published episodes:** 3 GB MP3 storage exceeds Free file storage and 30 GB
  transfer exceeds the 5 GB counters. Pro is the illustrative paid setup.
- **C modest private packages:** the 100-episode 5 MB/one-previous case is 1.6 GB total
  storage and is already above Free 1 GB file storage, so the illustrative cost moves to
  $25/month even before database/text or usage is added.

These are assumptions, not a forecast or measured account usage.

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

- Export the selected migration batch only after the owner approves the migration policy.
- For C1, standing consent for the named private data categories may authorize the batch;
  C2 may keep private-package commit and listener publication as separate policy decisions.
- Upload/copy without using a second owner identity or a separate per-episode confirmation
  outside the selected policy.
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
