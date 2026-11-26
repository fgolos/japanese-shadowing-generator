# Milestone 6 Phase 11A + 11B + 11B.1 Result: API Opt-In and Transcript-Only Episode Preview

Date: 2026-06-12

## 1. Goal and Scope

This result documents completed work for:

1. Phase 11A: backend API opt-in routing for episode preview.
2. Phase 11B: frontend normalization and minimal episode preview rendering.
3. Phase 11B.1: minimal frontend opt-in control and transcript-only UX hardening.

The implementation stayed bounded to API/frontend preview behavior and preserved legacy default behavior.

## 2. Completed Backend Work (Phase 11A)

Delivered in API/server behavior:

1. Added explicit opt-in request contract for `POST /api/generate-lesson`:
   - `formatVersion: "episode_v1"`
   - `episodeType: "podcast_drill"`
2. Preserved legacy default path when opt-in fields are omitted.
3. Added strict invalid-combination rejection with clear 4xx (`UNSUPPORTED_GENERATION_MODE`).
4. Routed valid opt-in requests to internal episode scaffolding mode.
5. Returned preview-oriented response envelope with:
   - `status`, `requestId`, `userMessage`
   - `formatVersion`, `episodeType`
   - `generationResult`
6. Kept preview route transcript-only by design:
   - no top-level `audio`
   - no top-level `script`
   - no top-level `sync`
   - no artifact write path
   - no library save path

## 3. Completed Frontend Work (Phase 11B)

Delivered in prototype frontend behavior:

1. Added episode-aware response normalization branch for `episode_v1/podcast_drill` payloads.
2. Mapped `generationResult.episode.sections[].steps[]` into transcript render model.
3. Rendered episode sections/steps in order with repeat/role/interaction metadata.
4. Kept existing legacy normalization/rendering flow unchanged.
5. Kept existing legacy transcript numbering behavior unchanged.
6. Kept preview route transcript-only:
   - player hidden
   - no sync playback assumptions
   - no audio/script attachments

## 4. Completed Frontend Opt-In and UX Hardening (Phase 11B.1)

Delivered in generation controls and preview UX:

1. Added minimal generation format selector in UI:
   - default: legacy generated lesson
   - opt-in: podcast drill preview
2. Request payload behavior:
   - default/unset sends legacy payload only
   - preview selection adds `formatVersion` and `episodeType`
3. Download-link handling hardened for transcript-only preview:
   - MP3 and script download controls hidden
   - stale link attributes cleared when hidden
4. No new episode library save/load behavior was added.

## 5. Manual Smoke Result

Manual smoke validation outcome:

1. Legacy generated lesson flow still works.
2. Podcast drill preview renders transcript correctly.
3. Audio player is hidden for preview.
4. MP3/script downloads are hidden for preview.
5. Episode previews are intentionally not saved to library yet.

## 6. Tests and Validation

Commands used for validation during this phase:

1. `node --test "learning-app/tests/*.test.js"`
2. `node --test tests/generation/server-api.test.js`
3. `npm test`

Result summary:

1. Frontend prototype tests passed.
2. Server API tests passed.
3. Full suite passed.
4. Optional skips remain expected:
   - optional Azure smoke test when `RUN_AZURE_SPEECH_SMOKE` is not enabled
   - ffmpeg/ffprobe-dependent optional integration tests when tools are unavailable

## 7. Explicitly Deferred / Out of Scope

Still deferred by design:

1. `episode_v1` library persistence and mixed read path (Phase 11C).
2. Azure/audio/artifact generation path for `episode_v1`.
3. Dual-pass/model-driven podcast generation.
4. Deployment/accounts/streaming work.

## 8. Files Touched Across 11A/11B/11B.1

Backend/API:

1. `server/index.js`
2. `tests/generation/server-api.test.js`

Frontend:

3. `learning-app/index.html`
4. `learning-app/scripts/app.js`
5. `learning-app/scripts/lesson-view-model.js`
6. `learning-app/styles/main.css`
7. `learning-app/tests/app.settings.test.js`
8. `learning-app/tests/lesson-view-model.phase7.test.js`
