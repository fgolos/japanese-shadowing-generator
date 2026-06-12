# Milestone 6 Phase 11C Result: Library Save/Load for Transcript-Only Episode Preview

Date: 2026-06-12

## 1. Goal and Scope

Phase 11C goal was to add local library persistence and mixed load support for transcript-only `episode_v1` podcast drill previews while preserving legacy lesson behavior.

In-scope outcome:

1. Episode preview (`formatVersion: "episode_v1"`, `episodeType: "podcast_drill"`) can be saved to the existing local library.
2. Mixed legacy and episode preview entries are supported in list/read/delete paths.
3. Episode preview entries remain transcript-only and do not introduce legacy audio/script/sync artifacts.
4. Legacy lesson package behavior remains unchanged.

## 2. Backend and Library Behavior Added

Implemented behavior in local library storage:

1. Episode preview entries are saved with explicit type metadata (`storageKind`, `formatVersion`, `episodeType`) for mixed inventory support.
2. Episode preview entries persist `generationResult` + metadata/settings/diagnostics/validation metadata.
3. Episode preview entries intentionally do not persist `audio.mp3`, `script.txt`, or `sync.json`.
4. Legacy entries continue to use unchanged lesson package files (`lesson.json`, `sync.json`, `script.txt`, `audio.mp3`, metadata/settings/diagnostics/validation-meta).
5. Library read path supports both storage kinds (legacy package and episode preview scaffold record).

## 3. API Behavior

Implemented API behavior in Phase 11C:

1. Successful episode preview generation now performs best-effort library save.
2. Library detail response for episode previews returns:
   - `formatVersion`
   - `episodeType`
   - `generationResult`
   - `metadata`
   - `settings`
   - `diagnostics`
   - `validationMeta`
3. Episode preview library detail does not return legacy media fields (`audio`, `scriptText`, `sync`).
4. Legacy lesson detail response shape remains unchanged.

## 4. Frontend Behavior

Implemented frontend library UX behavior:

1. Library list metadata labels distinguish legacy generated lessons vs podcast drill previews.
2. Saved episode previews load through existing episode normalization/rendering path as transcript-only.
3. For saved episode previews:
   - player is hidden
   - MP3/script download controls are hidden
   - transcript-only notice is shown
4. Legacy saved lessons continue to load/play/download normally.

## 5. Tests and Validation

Validated command:

1. `npm test`

Latest validated result for this phase:

1. `385` passed
2. `12` skipped
3. `0` failed

## 6. Manual Smoke Summary

Manual smoke outcomes:

1. Legacy lesson save/load/play/download passed.
2. Podcast drill preview save/list/load transcript-only passed.
3. Delete flow for both legacy and episode preview entries passed.

## 7. Explicitly Deferred

Still deferred and out of scope after Phase 11C:

1. Azure/audio generation for `episode_v1`.
2. MP3/script/sync artifact generation for `episode_v1`.
3. Dual-pass/model-driven podcast generation.
4. Deployment/accounts/streaming.
