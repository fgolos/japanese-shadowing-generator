# Phase 5 — Retire the Legacy Generation Architecture

## Goal

Remove the legacy content-source generation architecture so that
`POST /api/generate-episode` is the only working generation endpoint. No public
request, browser state, or active route uses `contentSource` anymore. The real
AI planner / generation / speech behavior is unchanged — this phase is cleanup
and consolidation, not a new planner or generator.

## End state

- `POST /api/generate-episode` is the only generation endpoint.
- `POST /api/generate-lesson` is a tombstone: it responds `410 Gone` with
  `{ "status": "error", "errorCodes": ["LEGACY_GENERATION_ENDPOINT_REMOVED"] }`
  and performs **no** work — it does not read the body, and never reaches the
  planner, generation service, library, or artifact store.
- The universal input contract (`episodeInputContract.js`) rejects the retired
  legacy fields (`contentSource`, `topic`, `generationFormat`, `episodeType`)
  with `EPISODE_INPUT_UNKNOWN_FIELD`.
- Old saved library episodes remain readable and playable; the four finalized
  practice formats continue working.

## Removed

Server modules:

- `server/generation/contentSourcePracticeRouter.js`
- `server/generation/legacyEpisodeRequestAdapter.js`

Browser modules:

- `learning-app/scripts/generationModelConfig.js`

Server code (`server/index.js`):

- Imports of the legacy router / adapter.
- The legacy `/api/generate-lesson` route body (replaced by the 410 tombstone).
- Helpers tied to the legacy route: `readGenerateLessonBody`,
  `resolveMockStageDelayMs`, `resolveGenerationRouteMode`,
  `normalizeEpisodeGenerationMode`, and the `routingMetadata` payload branch.
- The `serviceEpisodePreviewReal` injection seam was renamed to
  `episodeGenerationService` (the scaffolding `episodePreviewService` was
  dropped).

Browser code (`learning-app/scripts/app.js`):

- `GENERATION_FORMATS`, `CONTENT_SOURCES`, the `generationModel` resolver,
  `resolveLegacySourceAndPractice`, `buildGenerationRequestPayload`,
  `isGenerateRequestReady`, and the dead legacy content-source UI cluster.
- Legacy textbook-specific naming was generalized to "reference image"
  (`referenceImage`, `validateReferenceImageFile`, `REFERENCE_IMAGE_*` codes,
  `.reference-*` CSS classes).

## Preserved

- The private `contentSource` plumbing field used internally by the vocabulary
  generator seam is **kept** — it is not a public request field.
- The display-only `resolveLibraryLessonTypeLabel` mapping that renders stored
  `canonicalEpisodeType` values from previously saved records.

## Tests

- `tests/generation/phase5-legacy-retirement.test.js` pins the end state
  (410 tombstone, no work performed, deleted modules absent, universal endpoint
  still succeeds, legacy fields rejected, old library records still load).
- Legacy browser readiness/content-source tests and the legacy server-API tests
  were removed; library CRUD HTTP coverage migrated to
  `tests/generation/server-non-generation-api.test.js`.

## Migration note

Clients calling `POST /api/generate-lesson` must switch to
`POST /api/generate-episode` with the universal request shape:

```json
{ "input": { "text": "…", "images": [] }, "practiceFormat": "auto", "targetDurationSec": 300 }
```
