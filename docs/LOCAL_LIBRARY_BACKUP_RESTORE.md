# Local library backup and restore

This owner-run CLI creates an independent local snapshot for issue #140. It does not upload
anything, call Azure or Supabase, start a server, migrate the library or change application
storage semantics.

## Coverage

The CLI requires explicit absolute roots:

- `--library`: `LIBRARY_ROOT` or the existing library directory.
- `--publication`: `PUBLICATION_ROOT` or the publication directory.
- `--study-context`: the exact `STUDY_CONTEXT_PATH` file.
- `--study-context-v1-backup`: optional v1 migration sibling; defaults to
  `study-context.v1.backup.json` beside the study-context file.
- `--study-context-corrupt`: optional corrupt-context sibling; defaults to
  `study-context.corrupt.json` beside the study-context file.
- `--artifact-root`: optional request-scoped `ARTIFACT_ROOT`; artifact TTL data is staging,
  not an episode source of truth.

The snapshot preserves all regular files byte-for-byte, including unknown and legacy files.
This means file contents, not ACLs, timestamps, alternate data streams or empty directories.
Symlinks, junctions/reparse points, hard-linked files and special files are refused. Sensitive
filenames are rejected before their contents are read. The manifest contains sizes, relative
paths and SHA-256 hashes, but no source absolute paths, private text, `.env`, API keys or auth
sessions. Its printed SHA-256 is a useful integrity fingerprint to record separately, not a
signature or protection against someone who can replace both snapshot and manifest.

Artifact files are counted by name and size but excluded from the payload by default. To copy
them, pass `--include-artifacts` explicitly; they remain request-scoped staging data, not episode
source of truth.

Inventory validates the library index and every active and retained package, including required
audio/script/sync data and saved source-input references. It reports preserved orphan package
directories and unknown library root entries, plus stale or orphaned publication approvals.
Missing packages, invalid pointers, unsafe paths and malformed required data stop the operation.

The backup is not a cloud export. Cloud-only published objects and cloud state are outside
the snapshot and must be inventoried separately before any future migration.

Inventory and backup use the same source-root guard. A source root may live under another
worktree's normal `runtime` directory, but it must be disjoint from the checkout running the
backup tool. This keeps the tool from scanning its own code,
`.env`, or unrelated repository files while still allowing an explicit backup of a separate
checkout's data roots. The tool does not discover worktrees or infer roots from `.env`.

## PowerShell runbook

Before inventory, enumerate the owner's worktrees from a known repository checkout and keep a
local worksheet row per worktree:

```powershell
git -C C:\path\to\known-checkout worktree list --porcelain
```

For each row, record the worktree path, branch/commit and effective library, publication,
study-context, v1-backup, corrupt-context and artifact roots. If a setting is unset, use the
documented default for that worktree; otherwise enter the explicitly configured path. Do not open
`.env` or scan the home directory to discover roots. Keep this worksheet local; do not paste
owner paths into GitHub.

Canonicalize existing paths with `Resolve-Path` (and normalize absent optional paths with
`[IO.Path]::GetFullPath()`); compare Windows paths case-insensitively. Deduplicate only rows whose
complete root sets are identical. If two rows share one root but differ in another, record that
shared root and keep both root sets: the snapshots represent different configurations.

Run the CLI from a clean tool checkout in a separate location. The tool checkout and each source
root must be disjoint (neither contains the other). Inventory and backup reject roots inside the
tool checkout or containing the tool checkout, but allow explicit data roots inside a different
checkout. Do not move or rename the owner's original data to satisfy this guard.

When all roots are using defaults in the selected source worktree, resolve them explicitly:

```powershell
$sourceCheckout = 'C:\worktrees\owner-source'
$toolCheckout = 'C:\worktrees\backup-tool'
$library = Join-Path $sourceCheckout 'runtime\library'
$publication = Join-Path $sourceCheckout 'runtime\publication'
$studyContext = Join-Path $sourceCheckout 'runtime\study-context.json'
$artifacts = Join-Path $sourceCheckout 'runtime\artifacts'
Push-Location $toolCheckout
```

If any roots are custom, replace only those variables with their owner-confirmed absolute paths.
Do not assume that a custom `LIBRARY_ROOT` changes the other roots; resolve each setting
independently. Keep the tool checkout and destination outside all source roots.

Stop every server, generation, publication process and writer using those roots before inventory
or backup. Do not assume multiple worktrees share the same library, publication, study-context
or artifact roots. Inventory is read-only and applies the same tool-checkout exclusion as backup;
run both from the separate tool checkout using the same explicitly resolved roots.

The writer flag is an operator attestation, not an OS-level lock. The tool takes repeated
inventories and checks for changes, but cannot prevent a writer from starting during the
operation. Stop writers externally and keep them stopped until the command finishes.

Run read-only inventory:

```powershell
npm run library:backup -- inventory `
  --library $library `
  --publication $publication `
  --study-context $studyContext `
  --artifact-root $artifacts
```

Review the per-root counts, orphan/unknown-entry counts and stale/orphan-approval counts. Resolve
anything unexpected before backup; the tool deliberately preserves reported orphan/unknown
files instead of silently deleting them. Run one inventory per distinct root set, never combine
indexes from separate worktrees.

Create the first snapshot on a separately connected, independently protected storage device.
The destination must not exist and must not overlap any source root. Record the duration locally
and check the exit code:

```powershell
$elapsed = Measure-Command {
  npm run library:backup -- backup `
    --library $library `
    --publication $publication `
    --study-context $studyContext `
    --artifact-root $artifacts `
    --destination D:\JapaneseShadowing\snapshot-20261129 `
    --confirmed-writers-stopped
  if ($LASTEXITCODE -ne 0) { throw "Backup failed with exit code $LASTEXITCODE." }
}
"Backup duration: $($elapsed.TotalSeconds) seconds"
```

Encrypt the external destination with the owner's established Windows encryption mechanism.
The CLI does not create encryption keys, store secrets or manage retention. A second folder on
the same disk is not an independent backup. The destination must be outside the tool checkout
and every source root, on the separately protected storage device.

Independently verify the completed snapshot:

```powershell
npm run library:backup -- verify --snapshot D:\JapaneseShadowing\snapshot-20261129
```

Restore only to a new disposable target:

```powershell
npm run library:backup -- restore `
  --snapshot D:\JapaneseShadowing\snapshot-20261129 `
  --target C:\isolated\restore-20261129 `
  --library $library `
  --publication $publication `
  --study-context $studyContext `
  --artifact-root $artifacts
```

The restored layout separates roots under `target/library`, `target/publication`,
`target/study-context`, `target/study-context-v1-backup`, `target/study-context-corrupt`, and
(only when included) `target/artifacts`. Each study-context alias contains its original filename.
The v1 and corrupt siblings are preserved evidence, not automatically selected as the active
context. Restore requires the original root paths as overlap guards; it does not write to them.

For an offline launch check, use a clean code worktree with no `.env`, disconnect it from the
network, and use a local Windows account/session without provider or cloud credentials in its
environment. `APP_MODE=mock` prevents provider generation, but the disconnected, credential-clean
session is an additional guard. Do not open, copy, print, or edit the owner's `.env`; the
application refuses startup if `.env` contradicts `APP_MODE`.

```powershell
Push-Location C:\isolated\clean-code-worktree
if (Test-Path .env) { throw "Use a clean code worktree without .env for isolated restore UAT." }
$env:LIBRARY_ROOT = 'C:\isolated\restore-20261129\library'
$env:PUBLICATION_ROOT = 'C:\isolated\restore-20261129\publication'
$studyContextDirectory = 'C:\isolated\restore-20261129\study-context'
$restoredContext = Get-ChildItem -LiteralPath $studyContextDirectory -File -ErrorAction SilentlyContinue
if ($restoredContext) {
  if (@($restoredContext).Count -ne 1) { throw "Expected one restored active study-context file." }
  $env:STUDY_CONTEXT_PATH = $restoredContext[0].FullName
} else {
  $env:STUDY_CONTEXT_PATH = Join-Path $studyContextDirectory 'study-context.json'
}
$env:ARTIFACT_ROOT = 'C:\isolated\restore-20261129\artifacts'
$env:APP_MODE = 'mock'
npm run dev
```

Confirm the restored episode can be listed, played, and its transcript and saved source inputs
read. If testing a v1 context migration, first copy its preserved file into a separate disposable
context directory and point `STUDY_CONTEXT_PATH` there; never promote the v1 backup or corrupt
file over the active context by default. A corrupt sibling is for deliberate manual recovery only.
Stop the process before removing the disposable restore. Never point the app at an original root
for this check.

## Failure and UAT rules

- The command fails nonzero if a writer fence is not confirmed, a source changes, a file hash
  changes, a required package or active pointer is inconsistent, a path is unsafe, or a
  destination already exists or overlaps a source.
- Backup uses a staged destination, and verification must pass before the staged snapshot is
  published to the requested destination.
- Restore rejects an existing target, copies into a unique sibling staging directory, rereads
  staged files, checks exact file-set hashes and semantic integrity, then publishes the completed
  directory. It verifies the published target before reporting success and removes only its own
  stage (or just-published target) on a detected failure. If the process is forcibly terminated,
  a hidden `.restore-<id>` staging directory may remain beside the target; confirm no restore
  process is running and inspect that exact directory before removing it. Never use an incomplete
  stage as a restore.
- Owner UAT must use real local files only in a disposable restore location. It must not use
  paid generation, real Supabase queries, real publication or original-root destructive actions.
- The owner records snapshot size, file counts, duration and destination type without publishing
  private paths or private text.
