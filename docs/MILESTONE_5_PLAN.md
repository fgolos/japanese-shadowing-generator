# Milestone 5 Plan

Date: 2026-06-11

## 1. Current State After Milestone 4

Milestone 4 delivered quality controls and review visibility while preserving the Milestone 3 request-scoped generation pipeline.

Current verified state:

- Generated lesson flow works end-to-end through `POST /api/generate-lesson`.
- Frontend settings controls exist (duration, learner level, focus, optional advanced settings).
- Actual duration review exists via `validationMeta.durationReview`.
- Developer review panel exists and surfaces diagnostics/review metadata.
- Naturalness review exists via `validationMeta.naturalnessReview`.
- Artifacts are still ephemeral runtime files under local `runtime/artifacts` with TTL cleanup.

## 2. Milestone 5 Objective

Milestone 5 should make the app practically usable for regular Japanese study while staying private-first and architecture-safe.

Primary objective:

- Add persistent local lesson library capability (private/local only).
- Allow reopening previously generated lessons.
- Preserve Milestone 3 request-scoped generation architecture.
- Keep Azure provider-backed real-use path documented, explicit, and testable.

## 3. Scope Boundaries For This Milestone

In scope:

- Local/private persistence for lesson metadata and references to generated artifacts.
- Basic library operations: list, detail, delete, reopen in existing player.
- Real-use Azure readiness documentation and smoke-test guidance.

Out of scope:

- Accounts/authentication.
- Deployment/infrastructure expansion.
- Streaming/background-job architecture changes.
- Cloud sync or cloud storage for lesson library.
- Word-level sync.
- Anki export.
- Lesson editor.
- Public sharing.
- API behavior rewrites for existing generation endpoint.

## 4. Architecture Constraints

Milestone 5 must preserve these constraints:

- Keep mock mode deterministic and test-friendly.
- Keep Azure modes provider-backed and optional.
- Keep current audio package pipeline unchanged (instance expansion, synthesis dedupe, pause insertion, WAV assembly, MP3 encode/probe, sync export).
- Avoid streaming/background jobs unless explicitly chosen in a later milestone.
- Avoid accounts/auth/deployment work in this milestone.
- Avoid word-level sync, Anki export, lesson editor, and public sharing.
- Do not change current `POST /api/generate-lesson` behavior in this planning pass.

## 5. Proposed Phased Plan

### Phase 1: Real-Use Azure Readiness (Docs + Checklist)

Goal:

- Ensure real-use Azure configuration is explicit, safe, and repeatable.

Planned outputs:

- Document expected env variable contract from `.env.example` and runtime behavior.
- Document supported mode combinations (mock/mock, real/mock, real/azure).
- Document manual smoke-test sequence for real-use readiness.
- Document cost/latency/failure considerations and retry expectations.
- Explicitly document no-secrets-in-docs policy.

Notes:

- This phase is documentation/checklist only.
- No implementation or credential changes.

### Phase 2: Local Lesson Metadata Model

Goal:

- Define a minimal durable lesson metadata model suitable for one private local user.

Planned metadata per saved lesson:

- `lessonId`
- `requestId`
- `topic` (entered topic)
- `title`
- `settings` (targetDurationSec, learnerLevel, lessonFocus, repetitionIntensity, pauseStyle)
- `createdAt`
- `artifactPaths`/artifact URLs (mp3/txt and optionally sync/lesson JSON references)
- `diagnostics`
- `durationReview`
- `naturalnessReview`
- Optional lightweight status fields (`deletedAt` or equivalent if soft-delete is desired)

Storage options to compare:

1. JSON index + lesson artifact folders
- Pros: lowest complexity, matches existing file-based artifacts, easy local backup, no extra dependency.
- Cons: requires careful atomic writes/locking strategy for index updates.

2. SQLite
- Pros: stronger transactional semantics and query ergonomics.
- Cons: higher implementation and maintenance overhead for current repo scope.

Recommendation for this repo (Milestone 5):

- Choose JSON index + artifact folders as the first persistence slice.
- Keep data model forward-compatible with a future SQLite migration if needed.

### Phase 3: Backend Library API (First Slice)

Goal:

- Add minimal local library endpoints without changing generation behavior.

Planned API surface:

- List lessons: `GET /api/library/lessons`
- Get lesson detail: `GET /api/library/lessons/:lessonId`
- Delete lesson: `DELETE /api/library/lessons/:lessonId`

Behavior constraints:

- Preserve existing `POST /api/generate-lesson` contract and semantics.
- Saving strategy options:
  - Option A (preferred for safety): explicit save step after successful generation.
  - Option B: auto-save successful generation responses by default.
- Regeneration from library is deferred, not part of first slice.

Decision note:

- Final save strategy (explicit vs auto-save) is an open decision for Milestone 5 kickoff.

### Phase 4: Frontend Library View

Goal:

- Provide a simple private local lesson library UX integrated with current player.

Planned UX capabilities:

- Show list of saved lessons (title/topic/date/basic metadata).
- Open a saved lesson and reuse existing playback/transcript view.
- Show review metadata in existing developer review panel context.
- Delete saved lesson.

Explicit non-goals for UI:

- No accounts.
- No sharing.
- No collaborative features.
- No lesson editing.
- No cloud sync.

### Phase 5: Tests + Manual Real-Use Checklist

Goal:

- Add confidence coverage for persistence/library behavior while preserving deterministic mock workflows.

Planned test additions:

- Backend persistence tests (metadata index writes/reads/delete behavior, corruption/edge handling).
- Library route tests (list/detail/delete, error handling, not-found behavior).
- Frontend view-model/UI tests for library list/open/delete flows.
- Mock mode regression tests remain deterministic.
- Optional Azure smoke tests remain opt-in (`RUN_AZURE_SPEECH_SMOKE=1` style).

Manual checklist focus:

- Generate lesson in configured mode.
- Save lesson.
- Reload app and reopen saved lesson.
- Verify playback/sync/download links for reopened lesson.
- Verify duration/naturalness review metadata remains visible.
- Delete lesson and confirm it is no longer listed or openable.

## 6. Real-Use Readiness (Pre-Implementation Checklist)

### 6.1 Env Variables To Verify From `.env.example`

Core runtime:

- `PORT`
- `REQUEST_TIMEOUT_MS`

Generation and speech mode switches:

- `GENERATION_MODE` (`mock` or `real`)
- `SPEECH_MODE` (`mock` or `azure`)
- `MODEL_PROVIDER` (`azure_openai` or `openai_compatible`)

Azure OpenAI path:

- `AZURE_OPENAI_ENDPOINT`
- `AZURE_OPENAI_API_KEY`
- `AZURE_OPENAI_DEPLOYMENT`
- `AZURE_OPENAI_API_VERSION`

Optional OpenAI-compatible path:

- `MODEL_BASE_URL`
- `MODEL_API_KEY`
- `MODEL_NAME`

Azure Speech path:

- `AZURE_SPEECH_KEY`
- `AZURE_SPEECH_REGION`
- `AZURE_SPEECH_ENDPOINT` (optional override)
- `AZURE_SPEECH_VOICE`
- `AZURE_SPEECH_LOCALE`
- `AZURE_SPEECH_OUTPUT_FORMAT`
- `AZURE_SPEECH_REQUEST_TIMEOUT_MS`
- `AZURE_SPEECH_MAX_CONCURRENCY`
- `AZURE_SPEECH_RETRY_ATTEMPTS`
- `AZURE_SPEECH_SYNTHESIS_SETTINGS_VERSION`

Artifact/runtime knobs:

- `ARTIFACT_ROOT`
- `ARTIFACT_TTL_MS`

Optional debug/smoke toggles:

- `DEBUG_MODEL_PROMPTS`
- `RUN_AZURE_SPEECH_SMOKE`

Tooling overrides when needed:

- `FFMPEG_PATH`
- `FFPROBE_PATH`

### 6.2 How To Run Mock Mode

1. Set `.env` to:
- `GENERATION_MODE=mock`
- `SPEECH_MODE=mock`

2. Run:
- `npm test`
- `npm run dev`

3. Open `http://localhost:3000` and generate lesson.

Expected:

- Deterministic local behavior suitable for regression/testing.

### 6.3 How To Run Azure OpenAI + Azure Speech Mode

1. Set `.env` to:
- `GENERATION_MODE=real`
- `MODEL_PROVIDER=azure_openai`
- `SPEECH_MODE=azure`
- Configure all required Azure OpenAI and Azure Speech values.

2. Run:
- `npm test`
- `npm run dev`

3. Open `http://localhost:3000` and generate lesson.

Expected:

- Provider-backed lesson generation and speech synthesis through existing API path.

### 6.4 Manual Smoke Tests Before Real Study Use

Run this smoke checklist before relying on the app for study sessions:

- Generate one lesson in mock/mock mode (baseline regression).
- Generate one lesson in real/azure mode.
- Verify playback starts and can seek/skip/speed-change.
- Verify transcript highlight and click-to-seek behavior.
- Verify MP3/TXT download links work.
- Verify developer review shows settings, diagnostics, duration review, and naturalness review.
- Retry generation once to confirm error handling remains usable.

### 6.5 Expected Limitations Before Library Implementation

Until Milestone 5 persistence slice is implemented:

- Lessons are still request-scoped ephemeral artifacts.
- Reopening past generated lessons is not guaranteed after TTL cleanup.
- No durable local lesson history exists yet.

### 6.6 Learner Safety Reminder

Generated lessons should be reviewed by the learner before repeated study use, especially for topic fit, naturalness, and level appropriateness.

## 7. Acceptance Criteria For Milestone 5

Milestone 5 is complete when all are true:

- User can generate lessons with Azure-backed modes using documented env setup.
- User can save generated lessons locally (private-first).
- User can reopen saved lessons later and use existing playback flow.
- Review metadata (`durationReview`, `naturalnessReview`, diagnostics/settings context) remains available for reopened lessons.
- Tests pass for new persistence/library behavior and existing regressions.
- No accounts/auth, deployment expansion, streaming, or cloud library sync added.

## 8. Open Decisions For Milestone 5 Kickoff

1. Save trigger model:
- Explicit user save action after generation, or automatic save of each successful generation.

2. Delete semantics:
- Hard delete files immediately, or soft delete metadata first.

3. Metadata granularity:
- Store full lesson/sync snapshots in library index vs references to persisted files.

4. Index update strategy:
- Single JSON index with atomic write+rename policy and backup strategy details.

5. Future migration posture:
- Define objective triggers for moving from JSON index to SQLite in later milestones.
