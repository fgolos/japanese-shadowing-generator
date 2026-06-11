# Milestone 3 Phase 7 Result

Date: 2026-06-11

## Scope implemented

Phase 7 integrates frontend playback and transcript sync with the existing Phase 6 API response.

Implemented frontend behavior:

- Frontend now consumes enriched `POST /api/generate-lesson` success payload fields:
  - `lesson`
  - `validationMeta`
  - `audio`
  - `script`
  - `sync.instances`
  - `diagnostics`
- Generated MP3 is loaded into the existing audio player using `response.audio.src`.
- Generated transcript is rendered from lesson authoring segments (one visible line per source segment).
- Transcript highlighting uses playback-instance timing (`sync.instances`) and speech intervals.
- Clicking a transcript line seeks to the first playback instance for that source segment.
- Auto-scroll follows active source segment changes and does not repeatedly scroll for unchanged active segment.
- Download controls are shown only when valid metadata exists:
  - MP3: `response.audio.src`
  - Script: `response.script.src`
- Existing Milestone 1 static mode remains available for regression checks.

## Frontend response handling decisions

- Response normalization and required-field checks are handled in `lesson-view-model.js` through `normalizeGeneratedResponse`.
- If generation succeeds but required playback fields are missing:
  - lesson text is still rendered when possible,
  - player remains hidden,
  - clear user-facing error is shown.
- Script download falls back to a generated text data URL when `script.src` is missing.

## Transcript model

- Authoring segments are rendered once per source segment.
- Section headings are preserved.
- Japanese text is preserved exactly from segment text fields.
- Repeat marker is displayed as `xN` when repeat count is greater than one.
- Repeated playback instances re-highlight the same visible transcript line.

## Playback-instance sync behavior

- Active highlight rule:
  - active when `startMs <= currentMs < speechEndMs`
- Pause rule:
  - no active line when `speechEndMs <= currentMs < endMs`
- Ended playback clears active highlight.
- Lookup helpers added for deterministic behavior:
  - `findActivePlaybackInstance`
  - `getFirstInstanceForSource`
  - `mapInstanceToTranscriptLine`

## Click-to-seek behavior

- Seeks to first playback instance start for clicked source segment.
- Safe no-op when:
  - audio is not loaded,
  - mapping does not exist.

## Download controls

- MP3 and script links use backend-provided URLs and download names when available.
- Links are hidden when metadata is missing to avoid broken controls.

## Out of scope (not implemented in Phase 7)

- Backend generation pipeline changes
- Azure provider changes
- Artifact storage changes
- Persistence / lesson library
- User accounts
- Streaming generation
- Background jobs
- Multiple saved lessons
- Pronunciation editor
- Word-level highlighting
- Waveform visualization
- Phase 8 work
