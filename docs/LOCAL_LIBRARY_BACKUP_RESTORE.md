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
Symlinks, junctions/reparse points and special files are refused. The manifest contains sizes,
relative paths and SHA-256 hashes, but no source absolute paths, private text, `.env`, API keys
or auth sessions.

The backup is not a cloud export. Cloud-only published objects and cloud state are outside
the snapshot and must be inventoried separately before any future migration.

## PowerShell runbook

Stop every server, generation, publication process and writer in every worktree before
inventory or backup. Then run read-only inventory:

```powershell
npm run library:backup -- inventory `
  --library C:\absolute\library `
  --publication C:\absolute\publication `
  --study-context C:\absolute\study-context.json `
  --artifact-root C:\absolute\artifacts
```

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
`target/study-context`, and `target/artifacts`. Run the app with explicit isolated
`LIBRARY_ROOT`, `PUBLICATION_ROOT`, `STUDY_CONTEXT_PATH`, `ARTIFACT_ROOT` and
`APP_MODE=mock`. Do not point it at the original library.

## Failure and UAT rules

- The command fails nonzero if a writer fence is not confirmed, a source changes, a file hash
  changes, a required package or active pointer is inconsistent, a path is unsafe, or a
  destination already exists or overlaps a source.
- Backup uses a staged destination, and verification must pass before the staged snapshot is
  published to the requested destination.
- Restore rejects an existing target and removes only a target it created if a post-copy hash
  verification fails.
- Owner UAT must use real local files only in a disposable restore location. It must not use
  paid generation, real Supabase queries, real publication or original-root destructive actions.
- The owner records snapshot size, file counts, duration and destination type without publishing
  private paths or private text.
