# Cloud library architecture assessment

Date: 2026-11-29

Issue: #83

Status: product and architecture recommendation only. No migration, schema, production code,
`.env`, cloud write, deployment or removal of local episodes is authorized by this document.

## Executive recommendation

Do not move the library canonical source of truth to Supabase in the next change.

Keep the current **local-first library** for originals and full packages as the working
recommendation. A local package is the only repository-backed source that can contain the
audio, generated text, meanings/hints, sync timings, settings, diagnostics, study tags,
optional source inputs and retained versions together. Improve it with explicit backup and
restore checks, then offer a carefully gated hybrid in a later issue.

A hybrid should be considered only as:

```text
Windows local library  = canonical for generated/original source packages
Supabase               = canonical for the owner-published catalog, published revision and
                         listener text, not for drafts or every private original
Local disk staging     = ephemeral staging/cache for generation and publication
Independent backup     = a second copy of original bytes and a manifest, not another app library
```

Supabase does not become the source of truth for unapproved episodes. That boundary preserves
offline generation and makes an interrupted cloud outage reversible. The existing one-action
publication flow is retained.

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

## Architecture comparison

| Area | A: local-first, one-action publication | B: cloud-only library | C: hybrid, cloud-published catalog |
| --- | --- | --- | --- |
| Source of truth | Local complete library | Supabase database, metadata and original blobs | Local originals and revisions; Supabase published catalog/revision |
| Typical generation | Local save succeeds even if cloud is down | Save waits for cloud; unauthenticated generation unavailable | Local staging/save first; publication separate |
| Draft and error state | Local artifact/package plus visible result | Must exist as explicit cloud rows/jobs | Local staging plus explicit cloud publication state |
| Offline work | Works after provider credentials and app start | Not supported without a local cache/client queue | Fully usable for generation and local playback |
| iPhone | One-action publication | Direct and login-gated | Existing one-action publication |
| Windows login | Not required | Required for every library operation | Required only for cloud publication |
| MP3 + metadata | Local package, revision-aware | Requires careful upload and database transaction design | Local package canonical; cloud receives only allow-listed publishables |
| Revisions | Complete package plus one previous version | Requires revision/blob retention policy | Keep local; publish content-addressed revisions |
| Delete | Hard local delete | Deletes originals unless a separate archive exists | Local and cloud deletion must remain explicit and independent |
| Recovery | Independent backup + restore needed | Vendor backup plus independent original export | Independent backup + cloud restore/export |
| Migration | Low change; strengthen backup | High data/privacy risk | Medium change with reversible publication |
| Vendor lock-in | Low for library | High for originals and source inputs | Medium, limited to published data |
| Privacy | Local, with explicit cloud allow-list | All private originals leave local control | Private originals stay local; only listener fields and text leave |

## Lifecycle assessment

### Candidate states

A future cloud-backed implementation needs an explicit lifecycle rather than an inferred
HTTP success:

```text
draft
generating
artifact_ready
validating
save_staging
saved_local
saved_cloud
published
failed
retryable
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

### Supabase unavailable

For options A and C, generation and local playback continue. Cloud status becomes stale or
unknown; publication creates no cloud mutation until connectivity is restored. A repeated
publication re-reads live state and reuses content-addressed MP3 paths and plan hashes.

For option B, an outage prevents saving, listing or restoring unless a local cache is
maintained. Any cache must be marked clearly as a cache, not a second library, and writes
must be queued without falsely reporting success.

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

The independent backup must cover:

- `runtime/library/index.json`;
- every complete initial and version package;
- source inputs and original images;
- study context and Minna catalog version;
- publication approvals;
- a date-stamped manifest containing relative paths, byte counts and SHA-256 hashes;
- a restore log.

The backup must not silently treat a cloud transcript as the complete original. It must
prefer original MP3 files and package manifests. Supabase database backups do not include
Storage objects, according to the official backup documentation.

Restore procedure:

1. Restore a recent backup to a disposable folder.
2. Verify every manifest hash and byte count.
3. Reject links, junctions or paths outside the backup root.
4. Verify every active and previous library package can be opened.
5. Verify a sample MP3, source-input manifest and sync package.
6. Start the app with `LIBRARY_ROOT` pointing at the restored copy.
7. Compare restore inventory against the manifest and record missing or extra files.
8. Only after restore UAT is accepted, switch the normal library root.

No backup cleanup or deletion of originals is allowed until restore UAT passes.

Supabase official documentation currently recommends regular `db dump` exports for Free-tier
projects and notes that database backups do not include Storage objects. Pro and higher plans
have scheduled database backups, with PITR as a paid add-on. The current cloud schema also
contains no original source-input package, full script or previous revisions.

## Data privacy and RLS

Cloud-only is the riskiest privacy boundary because every private original, image and source
text would move to the cloud.

The hybrid boundary should retain:

- source inputs and originals on the local backup/library;
- only title, study, duration and listener-allow-listed fields in `episodes`;
- only revision-matched allow-listed text in `episode_transcripts`;
- no source-input paths, prompts, provider configuration or diagnostics.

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

Illustrative storage only, before database text and overhead:

| Assumption | 100 episodes | 500 episodes | 1,000 episodes |
| --- | ---: | ---: | ---: |
| 3 MB active MP3 each | 300 MB | 1.5 GB | 3 GB |
| 10 MB package/source set each | 1 GB | 5 GB | 10 GB |
| 30 MB package/source set each | 3 GB | 15 GB | 30 GB |

These are planning assumptions, not Supabase measurements. The largest predictable cost in
the current listener is repeated MP3 egress, while a cloud-only move could add original
source images, source text, full scripts and duplicate revisions.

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

- Approve the hybrid/local-first recommendation.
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

- Freeze writes for the cutover window or implement an explicit conflict policy.
- Run reconciliation and a restore drill.
- Publish or set the cloud source of truth only after owner acceptance.
- Keep local originals read-only as a rollback source.
- Do not enable automatic cloud-only login.

### Rollback

Rollback does not mean deleting cloud data or local originals. It means:

1. disable the cloud canonical feature flag;
2. restore Windows to local library reads;
3. retain the last verified local backup and cloud snapshot;
4. preserve all uploaded objects and database exports;
5. reconcile any publication changed during dual-read;
6. continue the existing one-action publisher.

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

- the owner approves the hybrid boundary and source-of-truth decision;
- independent backup and restore UAT are designed and pass;
- full source-input privacy requirements are written;
- cloud draft/generation lifecycle and idempotency are specified;
- cost alerts and billing limits are agreed;
- RLS and Windows/iPhone session expectations are reapproved;
- migration has a tested rollback and no automatic original deletion.
