# Local library backup and restore

This owner-run CLI creates an independent local snapshot for issue #140. It does not upload
anything, call Azure or Supabase, start a server, migrate the library or change application
storage semantics.

## Coverage

The CLI requires explicit absolute roots:

- `--library`: `LIBRARY_ROOT` or the existing library directory.
- `--publication`: `PUBLICATION_ROOT` or the publication directory.
- `--study-context`: the exact `STUDY_CONTEXT_PATH` file.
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

## PowerShell runbook

Treat each worktree and each distinct configured root set as a separate backup source. Stop
every server, generation, publication process and writer using those roots before inventory or
backup. Run the commands once for each root set, record which worktree/root set they describe,
and keep each snapshot separate. Do not assume multiple worktrees share the same library,
publication, study-context or artifact roots.

The writer flag is an operator attestation, not an OS-level lock. The tool takes repeated
inventories and checks for changes, but cannot prevent a writer from starting during the
operation. Stop writers externally and keep them stopped until the command finishes.

Run read-only inventory:

```powershell
npm run library:backup -- inventory `
  --library C:\absolute\library `
  --publication C:\absolute\publication `
  --study-context C:\absolute\study-context.json `
  --artifact-root C:\absolute\artifacts
```

Review the per-root counts, orphan/unknown-entry counts and stale/orphan-approval counts. Resolve
anything unexpected before backup; the tool deliberately preserves reported orphan/unknown
files instead of silently deleting them.

Create the first snapshot on a separately connected, independently protected storage device.
The destination must not exist and must not overlap any source root:

```powershell
npm run library:backup -- backup `
  --library C:\absolute\library `
  --publication C:\absolute\publication `
  --study-context C:\absolute\study-context.json `
  --artifact-root C:\absolute\artifacts `
  --destination D:\JapaneseShadowing\snapshot-20261129 `
  --confirmed-writers-stopped
```

Encrypt the external destination with the owner's established Windows encryption mechanism.
The CLI does not create encryption keys, store secrets or manage retention. A second folder on
the same disk is not an independent backup.

Independently verify the completed snapshot:

```powershell
npm run library:backup -- verify --snapshot D:\JapaneseShadowing\snapshot-20261129
```

Restore only to a new disposable target:

```powershell
npm run library:backup -- restore `
  --snapshot D:\JapaneseShadowing\snapshot-20261129 `
  --target C:\isolated\restore-20261129 `
  --library C:\absolute\library `
  --publication C:\absolute\publication `
  --study-context C:\absolute\study-context.json `
  --artifact-root C:\absolute\artifacts
```

The restored layout separates roots under `target/library`, `target/publication`,
`target/study-context`, and (only when included) `target/artifacts`. Restore requires the
original root paths as overlap guards; it does not write to them.

For an offline launch check, use a clean code worktree with no `.env` file, set every storage
root to the restored paths, and use mock mode. Do not open, copy, or edit the owner's `.env`;
the application refuses startup if `.env` contradicts `APP_MODE`.

```powershell
Push-Location C:\isolated\clean-code-worktree
if (Test-Path .env) { throw "Use a clean code worktree without .env for isolated restore UAT." }
$env:LIBRARY_ROOT = 'C:\isolated\restore-20261129\library'
$env:PUBLICATION_ROOT = 'C:\isolated\restore-20261129\publication'
$env:STUDY_CONTEXT_PATH = 'C:\isolated\restore-20261129\study-context\study-context.json'
$env:ARTIFACT_ROOT = 'C:\isolated\restore-20261129\artifacts'
$env:APP_MODE = 'mock'
npm run dev
```

Confirm the restored episode can be listed, played, and its transcript and saved source inputs
read. Stop the process before removing the disposable restore. Never point the app at an
original root for this check.

## Failure and UAT rules

- The command fails nonzero if a writer fence is not confirmed, a source changes, a file hash
  changes, a required package or active pointer is inconsistent, a path is unsafe, or a
  destination already exists or overlaps a source.
- Backup uses a staged destination, and verification must pass before the staged snapshot is
  published to the requested destination.
- Restore rejects an existing target, rechecks the exact restored file set and hashes, and
  validates library, approval, study-context and source-input semantics before reporting success.
  If post-copy validation fails, it removes only the target directory it created.
- Owner UAT must use real local files only in a disposable restore location. It must not use
  paid generation, real Supabase queries, real publication or original-root destructive actions.
- The owner records snapshot size, file counts, duration and destination type without publishing
  private paths or private text.
