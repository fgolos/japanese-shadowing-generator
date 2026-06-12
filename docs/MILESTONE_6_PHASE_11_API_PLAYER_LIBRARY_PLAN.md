# Milestone 6 Phase 11 Plan: API, Player, and Library Usability for episode_v1

Date: 2026-06-12

## 1. Phase Objective

Define a bounded Phase 11 implementation that makes `episode_v1` `podcast_drill` practically usable in this repo while preserving existing `shadowing_v1` behavior and avoiding large architecture churn.

This is a planning document only.

## 2. Current State After Phase 10

What exists now:

1. Internal deterministic `podcast_drill` builder exists and is gated behind service `episodeMode: "scaffolding"`.
2. Internal service output for scaffolding uses the Phase 9 `generationResult` envelope.
3. Public `POST /api/generate-lesson` still assumes legacy `lesson` output and then runs audio/script/sync packaging.
4. Prototype app and view-model currently assume generated responses contain `lesson`, `audio`, `script`, and `sync`.
5. Library save/load currently persists a legacy-style package (`lesson.json`, `sync.json`, `script.txt`, `audio.mp3`, metadata/settings/diagnostics/validation-meta).

Implication:

- `episode_v1` is implemented internally but is not yet safely exposed as a user-selectable end-to-end path in API/player/library.

## 3. Recommended Architecture for Safe Exposure

### 3.1 Design Principle

Keep legacy flow stable by default and introduce `episode_v1` via explicit, versioned response branching rather than changing existing default payload contracts.

### 3.2 Recommended Entry Strategy

Add bounded opt-in request mode at API layer for `episode_v1` preview-style generation, while keeping existing requests unchanged.

Recommended request extension:

- Optional `formatVersion` and `episodeType` fields in `POST /api/generate-lesson`.
- Default behavior when omitted remains current legacy generation path.

Recommended initial supported opt-in:

- `formatVersion: "episode_v1"`
- `episodeType: "podcast_drill"`

### 3.3 Internal Routing

1. API validates opt-in fields.
2. API calls service with internal scaffolding mode for episode path.
3. API returns an episode-aware payload shape for opt-in requests.
4. Legacy path keeps current lesson plus audio/script/sync flow unchanged.

## 4. API Response Shape Options

### Option A: Replace top-level response shape for all clients

- Not recommended.
- High regression risk for existing prototype and tests.

### Option B: Keep one endpoint and branch by explicit opt-in request fields

- Recommended.
- Legacy callers get unchanged payload.
- Episode callers get episode-aware payload without breaking old clients.

### Option C: New dedicated endpoint for episode

- Viable fallback if branching complexity grows.
- Slightly higher surface area and duplicated API handling.

### Recommended Choice

Option B for Phase 11.

Legacy response remains unchanged.

Episode opt-in response should be explicit and self-describing, for example:

- `status`, `requestId`, `userMessage`
- `formatVersion: "episode_v1"`
- `episodeType: "podcast_drill"`
- `generationResult` (existing internal scaffold envelope)
- optional compatibility fields needed for UI preview mode

Important boundary:

- Do not remove or silently repurpose legacy response fields for default requests.

## 5. Frontend and Player Implications

Current frontend expects generated API responses with `lesson` plus `audio/script/sync`.

Phase 11 should add a bounded episode-aware UI path, not a redesign:

1. Add response normalization branch for episode opt-in payloads.
2. Add minimal episode transcript rendering from episode sections and steps.
3. Preserve existing transcript and player behavior for legacy lessons.
4. Keep current controls/layout; add only minimal mode/state handling.

Preview behavior recommendation:

- Episode Phase 11 can start as transcript-driven preview with clear labels when full runtime audio packaging is not yet available for episode path.

## 6. Library Save/Load Compatibility Strategy

### 6.1 Legacy Compatibility

Keep existing library format and endpoints fully compatible for current saved lessons.

### 6.2 Episode Persistence Plan

Introduce versioned metadata in index and per-lesson metadata to distinguish types without forcing migration.

Recommended additions for new entries:

- `formatVersion`
- `episodeType`
- `storageKind` (for example `legacy_lesson_package` vs `episode_scaffold_preview`)

### 6.3 No Forced Migration

1. Old entries remain readable as-is.
2. New code path handles both legacy and episode records.
3. Any background migration is deferred.

## 7. Tests Required Before Implementation Completion

### 7.1 API Tests

1. Legacy `POST /api/generate-lesson` behavior remains unchanged for default requests.
2. Episode opt-in request returns episode-aware payload.
3. Invalid opt-in combinations are rejected with clear 4xx errors.
4. Existing API regression tests remain green.

### 7.2 Service Integration Tests

1. Opt-in episode request uses scaffolding path.
2. Legacy default request does not enter episode path.
3. Phase 9 `generationResult` envelope remains unchanged for episode path.

### 7.3 Frontend/Player Tests

1. Legacy generated response normalization remains unchanged.
2. Episode response normalization path renders episode transcript sections/steps.
3. Existing transcript highlighting and repeat marker behavior remains stable for legacy flow.

### 7.4 Library Tests

1. Legacy list/read/delete behavior unchanged.
2. New versioned metadata fields are stored for episode entries.
3. Mixed library list with legacy and episode entries is stable and sorted correctly.
4. Loading legacy entries and episode entries follows correct normalization branches.

## 8. Explicit Non-Goals for Phase 11

Phase 11 explicitly excludes:

1. Dual-pass LLM generation.
2. Azure episode audio runtime.
3. Deployment/accounts/streaming work.
4. Large frontend redesign.
5. Forced migration of old library entries.

## 9. Risks and Open Decisions

### Risks

1. API branching can drift into implicit behavior if opt-in fields are underspecified.
2. Frontend complexity may increase if legacy and episode branches are mixed without clear normalization boundaries.
3. Library record drift risk if new metadata fields are optional or inconsistently written.

### Open Decisions

1. Exact opt-in request contract field names and validation rules.
2. Whether Phase 11 episode path returns audio/script/sync placeholders, preview-only fields, or a hybrid format.
3. Minimal player interaction model for episode preview in this phase.
4. Library storage shape for episode entries in Phase 11: reuse existing package files vs add episode-specific file set.

## 10. Proposed Small Implementation Phases After This Plan

### Phase 11A: API Contract and Routing

- Add explicit opt-in request contract and validation.
- Route opt-in episode requests to internal scaffolding path.
- Preserve legacy default behavior.

### Phase 11B: Frontend Normalization and Minimal Episode Rendering

- Add episode response normalization branch.
- Render episode sections/steps with minimal UI changes.
- Keep legacy rendering path unchanged.

### Phase 11C: Library Versioned Metadata and Mixed Read Path

- Add metadata fields for format/version/type.
- Preserve legacy record reading.
- Add episode read path without forced migration.

### Phase 11D: Regression Hardening

- Expand API, player, and library tests for mixed-mode behavior.
- Keep full suite green and document resulting contract decisions.
