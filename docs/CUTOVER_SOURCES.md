# Cutover source interface (owner CLI only)

`server/cloudLibrary/cutoverSources.js` exports:

```js
const inventory = await loadSources({
  snapshots: [
    { source: "worktree-a", archive: firstBackupDirectory, sha256: firstManifestPin },
    { source: "worktree-b", archive: secondBackupDirectory, sha256: secondManifestPin }
  ],
  legacy: { archive: legacyExportDirectory, sha256: legacyPin },
  cloud: { archive: recoveryExportDirectory, sha256: recoveryPin },
  mappings: [{ legacyId, source: "worktree-a", localId, version: "initial" }],
  retainedMappings: [{ path: retainedObjectKey, source: "worktree-b", localId: originalId, version: originalVersion }],
  studyContextSource: "worktree-b",
  keepHidden: [intentionallyHiddenEpisodeId]
});
```

`entries` holds `{source, localId, version, position, files, title, audioSha256, provenance}`
for each complete local package. Already committed cloud packages are in `cloudEntries`, not
in the import queue. `catalog` and `pending` are verified #142 snapshot rows and descriptors;
`pendingEntries` contains the verified originals for pending uploads. `position` is `active`, `previous`
or `retained`. `files` is a `Map<string, Buffer>` of original package files, not paths into
a mutable source. `"cloud"` is a reserved source label. `published` (also `publishedOnly`) lists verified legacy
publication records (`legacyId`, `audioSha256`, `revision`, `title`, `catalog`, `transcript`,
`mapping`); these are **not** replacement originals. `mapping` is either null or the explicitly
requested, verified source locator. `blockers` are `{code, ...locators}` objects; any blocker or
thrown verification error stops apply. `evidence` contains pinned, path-free archive identities.

Use `exportLegacy(remote, destination, protectedRoots)` with an already-authenticated owner
remote from `createRemote`. Use `verifyLegacy(archive, sha256)` offline; use
`restoreLegacy(archive, sha256, target, protectedRoots)` for a new, offline target.
`exportLegacy` returns `{sha256,fenceSha256}`. `legacyFence(remote)` independently rereads
all legacy listings and bytes, and returns their digest string; compare to `evidence.legacy.fenceSha256`.
Both remote methods use the already-authenticated owner and never return tokens. Stop all writers; export to private, independently
protected storage, record pins separately, and test restore. A hash is not a signature and
two labels are not evidence of two independent physical devices. Never pass account secrets,
session files, naked inventories or boolean "verified" flags to the planner.

## What is checked

- Both #140 manifests and their complete payloads pass the existing verifier. Each original
  handed to the planner is a fresh, size- and hash-checked read from the pinned inventory.
  The index, stored metadata and any approval are kept as provenance; an approval is not new
  consent. Unknown package files, previews without originals, orphan packages and unresolved
  cloud-ownership markers block import. Do not copy artifact staging into a package.
- An owner may keep **one** historical root index in its verified backup without importing it.
  Add `archiveOnlyIndex: {source, snapshotSha256, relativePath, sha256}` to the private worksheet.
  `relativePath` must be the exact root filename `index.json.backup-<13 decimal digits>`; both hashes
  must match the pinned snapshot and its file entry. The active `index.json` must still be present.
  The disposition is part of the new plan digest. Other unknown files and all other blockers remain
  blockers. Do not edit old plans, manifests, archives or source files.
- The legacy export reads the catalog, transcript rows (including publication timestamps)
  and the entire `listening-audio` bucket under the owner session. An absent transcript is
  recorded as absent. A missing transcript table, malformed/unclassified path, missing object, stale transcript,
  or disagreement between listing and downloaded payload stops the export. Both passes
  download every MP3 and transcript. Budget one full audio+text read per subsequent live fence.
  V2 legacy exports cover active MP3s **and** retained managed `episodes/<uuid>/<revision>.mp3`
  keys, even without a current catalog row. Every object records its size, timestamp and full
  SHA-256; the filename must match its digest prefix. V1 exports can still be restored offline,
  but must be replaced with a fresh v2 export for cutover. Retained objects count towards
  `legacy.audioBytes` and both fences in the transfer budget. Explicit `retainedMappings` link
  each object to a verified complete local or cloud package; they never create new catalog rows.
  At verification, compare the pinned listing (including sizes) **before** downloading any payload.
  The prepared desktop root records its verified project and owner, never credentials. A different
  project cannot start against that root and another owner cannot establish a publishing session.
- `studyContextSource` selects one of the pinned #140 snapshots when there are two different
  current study-context files. Missing is not a replacement for saved. The plan includes the
  selected source and digest, not the contents. `prepare-runtime` copies the original bytes
  locally after full verification; daily context is never uploaded. The other context and
  any v1 backup/corrupt copy remain in the independent snapshots.
- `keepHidden` acknowledges each baseline episode intentionally absent from **both** canonical
  clients. Nothing is hidden or made visible by this acknowledgement. Missing decisions block apply.
- The offline legacy restore is a **filesystem restore**, not a database write: `snapshot.json`
  holds rows and object descriptors, `objects/` contains the exact bucket keys, and `transcripts/`
  contains the exact UTF-8 bodies by episode/revision. Use a private, pre-existing parent
  directory. An interrupted run may leave an incomplete new directory: do not reuse it, and
  never report it as restored without exact-file-set and digest verification with the external pin.
- #142 archives for cutover must be v3. Export reads the owner's full immutable revision
  table, including packages no longer named by either catalog pointer. It compares all
  episode/revision/manifest pins before and after the copy and offline-verifies each package.
  V2 remains verifiable/restorable as a pointer-based backup; re-export for cutover.
  Pending uploads
  retain their originals and operation identity. Rollbacks reference existing verified packages.
  Pending operations are blockers, never assumed committed. Recheck the live immutable
  revision pins separately before authorizing cutover.
- `evidence.baselineBytes` is `evidence.cloud.bytes` (all committed object bytes, including
  each revision's manifest and derived transcript) plus `evidence.legacy.bytes` (audio
  and transcript bodies). No archive deduplication discount. Local `pendingBytes` and the
  two offline envelope `indexBytes` are reported separately, not charged as remote storage.
  These logical payload sizes are not estimates of total database or project usage.
- Explicit publication links prove equality of recording bytes and, when text exists,
  equality of the projected listener text/timings. Only final active revisions can be
  linked; an existing canonical target must also be listener-visible. The link does not prove that the legacy
  catalog contained the original authoring data. The independent backup remains necessary.
