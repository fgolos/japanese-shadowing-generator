# Milestone 4 Plan

Date: 2026-06-11

## Repository Inspection Summary

### 1. Current Lesson Schema And Validation

The current lesson authoring schema lives in `server/generation/schema/lesson.schema.json`.

The validated lesson object is intentionally compact:

- Top-level fields: `title`, `topic`, `language`, optional `topicSignals`, `sections`, and `generationWarnings`.
- `language` must be `ja`.
- Each section has `id`, `type`, and `segments`.
- Section types are fixed to:
  - `introduction`
  - `short_practice`
  - `expanded_practice`
  - `repeat_after`
  - `shadowing`
  - `natural_speed`
- Each segment has:
  - `id`
  - `text`
  - `chunkType`
  - `repeatCount`
  - `pauseAfterMs`
  - `synthesisSpeed`
  - `practiceMode`

Validation currently includes:

- JSON schema validation through AJV.
- Structural checks for duplicate ids, required section coverage, section order, empty text, and spoken numbering.
- Language checks for Japanese character ratio and foreign character contamination.
- Topic validation that is currently prompt-guided and user-reviewed rather than strict semantic validation.
- Level suitability warnings using simple segment-length and advanced-grammar marker heuristics.
- Pedagogical validation for introduction and natural-speed segment counts, segment length warnings, grammar-notation warnings, and experimental vocabulary-reuse metrics across sections.
- Estimated duration validation based on character count, `repeatCount`, `pauseAfterMs`, and `synthesisSpeed`.

The schema does not yet model user intent beyond the topic. It has no explicit fields for target duration, JLPT/Genki level, lesson style, grammar focus, vocabulary focus, politeness, naturalness notes, quality scores, or review annotations.

### 2. Current Prompt And Generation Pipeline

The generation prompt is built in `server/generation/promptBuilder.js`.

Current prompt behavior:

- Requests strict JSON only.
- Targets approximately Genki Lesson 16.
- Targets approximately five minutes, close to 300 seconds.
- Requires Japanese-only spoken text.
- Requires the six-section progression used by the schema.
- Gives section-specific guidance for repeat counts, pauses, synthesis speed, and practice mode.
- Gives prompt-level vocabulary reuse targets.
- Gives natural Japanese guidance such as avoiding awkward direct translation, overlong clauses, visible numbering, and textbook notation.
- Requires the requested topic to be preserved and used across all six sections.

The generation service in `server/generation/generateLessonService.js`:

1. Normalizes `topic` into `requestedTopic`.
2. Calls a provider adapter.
3. Strips markdown fences.
4. Parses JSON.
5. Removes unsupported `estimatedDurationSec` and `visibleLabel` fields if present.
6. Runs schema, structure, language, topic, pedagogical, level, and duration validation.
7. Performs one repair attempt when errors are repairable or duration is hard but plausibly fixable.
8. Returns `lesson`, `validationMeta`, warning codes, experimental diagnostics, and user-facing messages.

The provider adapter in `server/generation/providerAdapter.js` supports:

- Mock generation from fixtures.
- Azure OpenAI / Foundry-style generation.
- OpenAI-compatible chat-completions style generation.
- Optional prompt logging with `DEBUG_MODEL_PROMPTS=true` outside production.

The audio package pipeline remains separate from the text generation pipeline:

1. Expand playback instances from `repeatCount`.
2. Build a deduplicated synthesis plan.
3. Synthesize with mock or Azure Speech.
4. Insert local pauses.
5. Assemble a lossless WAV timeline.
6. Encode and probe MP3.
7. Build timing map.
8. Export script.
9. Validate the complete package.

### 3. Current Frontend Controls

The Learning App UI in `learning-app/index.html` and `learning-app/scripts/app.js` currently exposes:

- Mode selector:
  - Milestone 3 generation through `POST /api/generate-lesson`.
  - Milestone 1 static regression mode.
- Topic text input.
- Generate button.
- Playback controls:
  - play/pause
  - jump back five seconds
  - jump forward five seconds
  - playback speed selector
  - seek bar
  - current time and total time
- Transcript controls:
  - click-to-seek by transcript segment
  - auto-scroll behavior
  - manual scroll suspension
  - return to current segment
- Download links:
  - MP3
  - script TXT

The frontend does not yet expose controls for lesson duration, learner level, grammar focus, vocabulary reuse, lesson style, naturalness strictness, speaking speed profile, pause density, topic strictness, or review/debug information beyond a small repair/speech-mode status line.

### 4. Current Diagnostics And Debug Information

Current API response diagnostics include:

- generation mode
- speech mode
- speech provider
- playback instance count
- unique synthesis request count
- MP3 duration in milliseconds
- sync duration in milliseconds
- audio/sync duration delta

Current validation metadata includes:

- requested topic
- prompt topic line
- calculated estimated duration in seconds
- estimated duration band
- repair applied flag
- error codes
- warning codes
- experimental pedagogical diagnostics
- topic validation mode
- topic signals

Current server logging records generation events with:

- request id
- requested topic
- prompt topic line
- topic validation mode
- status
- error codes

Debug prompt logging exists through `DEBUG_MODEL_PROMPTS=true`, but there is no frontend debug panel, no review table, no side-by-side requested versus actual quality report, and no persisted review corpus.

### 5. Current Docs Related To Milestone 3

Milestone 3 documentation is complete and phase-oriented:

- `docs/MILESTONE_3_RESULT.md`
- `docs/MILESTONE_3_MANUAL_TEST_CHECKLIST.md`
- `docs/MILESTONE_3_PHASE_1_PLAN.md`
- `docs/MILESTONE_3_PHASE_2_PLAN.md`
- `docs/MILESTONE_3_PHASE_3_PLAN.md`
- `docs/MILESTONE_3_PHASE_4_PLAN.md`
- `docs/MILESTONE_3_PHASE_5_PLAN.md`
- `docs/MILESTONE_3_PHASE_6_RESULT.md`
- `docs/MILESTONE_3_PHASE_7_RESULT.md`
- `docs/MILESTONE_3_PHASE_7_TEST_CHECKLIST.md`

The Milestone 3 result establishes the important architecture to preserve:

- Stateless, request-scoped backend orchestration.
- Mode-driven text and speech providers.
- Sample-first internal timing.
- File-based runtime artifact serving with TTL cleanup.
- Frontend generated playback using backend-provided MP3, script, sync, and diagnostics.

### 6. Constraints Milestone 4 Should Respect

Milestone 4 should respect these constraints:

- Preserve the Milestone 3 request-scoped, stateless generation architecture.
- Keep artifact storage ephemeral unless a later milestone explicitly adds persistence.
- Do not make persistence, database work, user accounts, deployment, or streaming generation the main Milestone 4 goal.
- Maintain mock mode as the fast, deterministic testing path.
- Maintain Azure OpenAI and Azure Speech as provider-backed paths.
- Keep playback-instance expansion, synthesis deduplication, local pause insertion, WAV assembly, MP3 probing, timing-map generation, artifact serving, and synchronized frontend playback intact.
- Treat browser/audio-element duration and MP3 probe duration as evidence for runtime playback, while keeping generation-time duration estimation available for pre-audio repair.
- Add user-facing controls cautiously so the simple "topic to lesson" workflow remains usable.
- Keep advanced controls out of the primary path unless they clearly improve generation quality.
- Continue to separate hard validation failures from warnings and review heuristics.
- Avoid relying on heuristic Japanese quality checks as authoritative correctness judgments.

## Milestone 4 Objective

Milestone 4 should improve the quality and controllability of generated Japanese shadowing lessons while preserving the Milestone 3 architecture.

The main goal is not to add more infrastructure. The goal is to make each generated lesson more useful:

- Better fit the requested topic.
- Better match the requested duration.
- Better match the intended learner level.
- Sound more natural in Japanese.
- Offer practical controls without overwhelming the user.
- Give the developer enough review/debug information to tune prompts, schema, validators, and audio duration calibration.

Recommended Milestone 4 outcome:

> A user can generate a lesson with a small set of meaningful quality controls, and a developer can inspect whether the resulting lesson matched topic, level, duration, structure, naturalness, repetition, and audio timing expectations.

## Proposed User-Facing Controls

Milestone 4 should add controls in tiers.

Primary controls should stay simple:

- Topic.
- Target duration.
- Learner level.
- Lesson focus.

Advanced controls should be hidden behind a disclosure or compact advanced section:

- Repetition intensity.
- Pause style.
- Speaking speed profile.
- Topic strictness.
- Naturalness strictness.
- Output style constraints.

Recommended initial control set:

| Control | Type | Default | Purpose |
| --- | --- | --- | --- |
| Target duration | Select or segmented control | 5 minutes | Lets the user request shorter or longer lessons without editing prompts. |
| Learner level | Select | Genki Lesson 16 / lower-intermediate | Gives prompt and validators a concrete level target. |
| Lesson focus | Select | Balanced | Biases the lesson toward conversation, grammar pattern practice, vocabulary, or natural recap. |
| Repetition intensity | Select | Standard | Controls repeat counts and section density. |
| Pause style | Select | Standard shadowing pauses | Controls repeat-after comfort and shadowing flow. |

Potential level labels:

- Beginner review
- Genki Lesson 16
- Lower intermediate
- Intermediate

Potential lesson-focus labels:

- Balanced
- Grammar pattern
- Conversation flow
- Vocabulary reuse
- Natural recap

Potential repetition labels:

- Light
- Standard
- Heavy

Potential pause labels:

- Shorter pauses
- Standard pauses
- Longer repeat-after pauses

The UI should keep the default path one-screen and easy:

- Existing topic input remains first.
- Default controls should be selected automatically.
- Advanced controls should be optional.
- The Generate button should continue to work with topic only.

## Must-Have / Nice-To-Have / Deferred Controls

### Must-Have Controls

- Target duration:
  - Start with 3, 5, and 7 minutes.
  - Use the selected duration in prompt guidance, estimated duration validation, repair prompts, and actual audio calibration diagnostics.
- Learner level:
  - Start with the current default as the selected option.
  - Use it in prompt guidance and review metadata.
- Lesson focus:
  - Start with balanced, grammar pattern, conversation flow, and vocabulary reuse.
  - Use it to tune section instructions rather than changing the six-section structure.
- Developer/debug visibility toggle:
  - Display review metadata and diagnostics after generation.
  - Keep it development-oriented and unobtrusive.

### Nice-To-Have Controls

- Repetition intensity:
  - Maps to suggested repeat counts and section density.
  - Useful for duration control and shadowing comfort.
- Pause style:
  - Maps to pause ranges in prompt guidance.
  - Later can map to deterministic post-generation normalization.
- Naturalness strictness:
  - Standard versus stricter natural Japanese review.
  - Useful once review heuristics and manual review forms exist.
- Topic strictness:
  - Standard versus strict.
  - Useful for grammar topics or very narrow vocabulary requests.

### Deferred Controls

- Voice selection.
- Persistent user preferences.
- Saved control presets.
- Full lesson editor.
- Per-section manual duration targets.
- Word-level sync granularity.
- Streaming generation controls.
- Prompt-template editor in the UI.
- Public sharing or library metadata.

## Prompt And Schema Improvement Ideas

Milestone 4 should improve controllability without making the lesson schema bloated.

### Request Shape

Add a request settings object to the API input before expanding the lesson schema:

```json
{
  "topic": "string",
  "settings": {
    "targetDurationSec": 300,
    "learnerLevel": "genki_16",
    "lessonFocus": "balanced",
    "repetitionIntensity": "standard",
    "pauseStyle": "standard"
  }
}
```

Keep defaults server-side so older frontend requests remain valid.

### Prompt Builder

Refactor prompt building from `buildGeneratePrompt(requestedTopic)` to accept normalized settings:

- `requestedTopic`
- `targetDurationSec`
- target duration range
- learner level description
- lesson focus instructions
- repetition intensity guidance
- pause style guidance

Prompt improvements:

- Replace hard-coded five-minute wording with settings-driven target duration.
- Generate duration-specific section density guidance.
- Include a short "what good looks like" rubric in the prompt:
  - coherent context
  - controlled vocabulary
  - natural particles
  - no translationese
  - increasing fluency across sections
  - useful repetition
- Make topic handling more explicit:
  - grammar topic
  - vocabulary topic
  - situation/topic phrase
  - broad theme
- Ask for topic signals that are expected to appear in the lesson.
- Keep the output JSON-only contract.

### Repair Prompt

Update repair prompts to include:

- normalized settings
- actual target duration range
- specific failed metrics
- whether the lesson was too short or too long by estimate
- later, whether actual audio duration missed the target

### Lesson Schema

Avoid a large schema expansion in the first phase.

Possible schema additions after controls stabilize:

- Top-level `lessonSettings` echo:
  - target duration
  - learner level
  - lesson focus
  - repetition intensity
  - pause style
- Optional top-level `reviewNotes` generated by the model:
  - short array of Japanese-quality/self-check notes
  - should not be spoken
  - should not affect playback

Recommended sequence:

1. Add request settings and validation.
2. Add response metadata echo in `validationMeta`.
3. Only then consider adding schema fields if they genuinely help downstream review.

## Duration Calibration Strategy Using Actual Audio Duration

Milestone 3 already probes the final MP3 duration and compares MP3 duration to sync duration. Milestone 4 should use this real duration data to calibrate generation quality.

### Current State

Before audio exists, duration is estimated with:

- character count
- synthesis speed
- repeat count
- pause duration

After audio exists, the package has:

- assembled WAV duration
- probed MP3 duration
- sync duration
- duration delta

### Milestone 4 Strategy

Use two duration concepts:

- Estimated generation duration:
  - Available before synthesis.
  - Used for text repair decisions.
- Actual audio duration:
  - Available after MP3 probe.
  - Used for final acceptance, diagnostics, calibration, and future prompt tuning.

Add duration review metadata:

```json
{
  "durationReview": {
    "targetDurationSec": 300,
    "targetMinSec": 270,
    "targetMaxSec": 330,
    "estimatedDurationSec": 292,
    "actualAudioDurationSec": 305,
    "syncDurationSec": 304,
    "actualDeltaSec": 5,
    "actualBand": "valid"
  }
}
```

Recommended target bands:

- 3 minute lesson:
  - target 180 seconds
  - valid 160..210 seconds
- 5 minute lesson:
  - target 300 seconds
  - valid 270..330 seconds
- 7 minute lesson:
  - target 420 seconds
  - valid 380..470 seconds

Calibration workflow:

1. Continue pre-audio estimate validation to catch obviously bad model output.
2. Generate audio package as Milestone 3 does today.
3. Compare actual MP3 duration to requested target band.
4. Surface actual duration result in diagnostics/debug panel.
5. Track estimate-versus-actual ratio per speech mode and voice.
6. Adjust `BASE_MS_PER_CHAR` or introduce provider/voice-specific calibration constants only after enough samples exist.

Do not attempt multi-pass audio regeneration in the first Milestone 4 phase. It would increase cost and complexity. Start with measurement and review. Later, if actual duration misses are frequent, add one controlled post-audio regeneration pass as a separate phase.

## Japanese Naturalness Review Strategy

Japanese naturalness review should combine automated heuristics, model-assisted self-review, and manual human review.

### Automated Heuristics

Keep heuristics lightweight and transparent. They should produce warnings, not hard failures, unless the issue is objectively invalid.

Candidate checks:

- Segment length by learner level and practice mode.
- Excessive repeated sentence endings.
- Unnatural overuse of the same connector.
- Missing Japanese punctuation.
- Foreign character contamination.
- Spoken textbook notation.
- Suspicious translationese markers.
- Overly abrupt section transitions.
- Too much new vocabulary in late sections.
- Low topic-signal coverage.
- Core vocabulary not reused enough.
- Natural-speed section too disconnected from earlier sections.

### Model-Assisted Review

Add an optional review prompt after lesson generation in development mode or as a controlled backend step:

- Input: requested topic, settings, generated lesson JSON.
- Output: strict JSON review only.
- Review categories:
  - topic fit
  - level fit
  - naturalness
  - repetition usefulness
  - section progression
  - duration risk
  - suggested prompt/schema adjustment

The review model should not rewrite the lesson in the first version. It should report review findings only. Rewriting should remain part of the existing repair path until a later phase intentionally adds review-driven repair.

### Manual Review

Create a manual Japanese naturalness checklist for generated lessons:

- Does the lesson sound like something a Japanese speaker might actually say?
- Are particles natural?
- Are sentence endings varied but learner-appropriate?
- Are clauses speakable in one breath?
- Does the lesson avoid direct translation feel?
- Does each section continue the same context?
- Does the final natural-speed section feel like a natural recap rather than a new mini-lesson?
- Are repeated lines useful for shadowing rather than tedious?

Manual review should sample both:

- mock generation fixtures
- real Azure OpenAI generation

When possible, review should include listening, not just reading, because pauses, speed, and TTS prosody affect perceived naturalness.

## Debug / Review Panel Ideas

Add a collapsible "Review" or "Debug" panel below the generated lesson in development-oriented UI.

Recommended panel sections:

### Generation Summary

- Request id.
- Generation mode.
- Speech mode.
- Provider.
- Repair applied.
- Requested topic.
- Lesson topic.
- Settings used.

### Duration

- Target duration.
- Estimated duration.
- Actual MP3 duration.
- Sync duration.
- Actual duration band.
- Estimate versus actual difference.

### Structure

- Section count.
- Segment count per section.
- Playback instance count.
- Unique synthesis request count.
- Repeat count distribution.
- Pause range by section.
- Synthesis speed range by section.

### Quality Warnings

- Error codes.
- Warning codes.
- Experimental warning codes.
- Level warnings.
- Pedagogical overlap metrics.
- Topic signals.

### Japanese Review

- Naturalness warning list.
- Longest segments.
- Repeated sentence ending summary.
- Late-section new-content warning.
- Manual review notes field, if kept local-only in UI state.

### Artifacts

- MP3 URL.
- Script URL.
- MP3 byte length.
- Script byte length.
- MP3 content type.
- Script content type.

Keep this panel read-only in Milestone 4 unless a specific manual review notes feature is added. Do not make it a lesson editor.

## Manual Testing Strategy

Create `docs/MILESTONE_4_MANUAL_TEST_CHECKLIST.md` during implementation.

Manual testing should cover:

- Default topic-only generation still works.
- Each target duration option produces a lesson and audio package.
- Actual MP3 duration is shown and classified.
- Duration misses are visible in the debug/review panel.
- Learner level setting appears in request metadata and changes prompt guidance.
- Lesson focus setting produces visible content differences without breaking schema.
- Repetition intensity changes repeat-count distribution.
- Pause style changes pause distribution or prompt guidance.
- Existing playback behavior still works:
  - play/pause
  - seek bar
  - click-to-seek
  - auto-scroll
  - manual scroll suspension
  - MP3 download
  - TXT download
- Mock generation and mock speech still pass.
- Azure Speech still produces playable audio.
- Azure OpenAI generation still returns valid schema or clear validation errors.
- Debug panel never blocks normal playback.
- Error states remain clear and non-stack-trace.

Suggested manual topic set:

- Broad everyday topic: "talking about weekend plans"
- Grammar topic: "tari tari suru"
- Situation topic: "ordering at a cafe"
- Vocabulary topic: "health and sleep"
- Narrow topic: "asking a coworker to reschedule a meeting"

## Automated Testing Strategy

Automated tests should remain focused and deterministic.

Backend tests:

- Settings normalization:
  - defaults
  - valid duration options
  - invalid values rejected or normalized
  - backward compatibility with `{ topic }`
- Prompt builder:
  - includes requested topic
  - includes selected duration target and range
  - includes level and lesson focus guidance
  - does not include unsupported schema fields unless intentionally added
- Repair prompt:
  - includes settings
  - includes target duration range
  - includes estimate/duration repair action
- Duration validation:
  - supports multiple target durations
  - classifies estimated duration against dynamic bands
  - classifies actual audio duration against dynamic bands
- Review metadata:
  - combines estimated and actual duration fields
  - includes speech mode/provider where applicable
  - remains serializable
- Debug response shape:
  - generated responses include expected diagnostics and metadata
  - missing optional debug info does not break frontend normalization

Frontend tests:

- Settings controls have defaults.
- Request payload includes normalized settings.
- Existing topic-only path still works if settings are absent.
- Debug panel renders duration and warning metadata.
- Debug panel tolerates missing optional fields.
- Existing generated playback render model still handles `sync.instances`.

Integration tests:

- Mock generation plus mock speech with default settings.
- Mock generation plus mock speech with each target duration option if mock fixtures are adapted or parameterized.
- Audio package duration review metadata matches probed duration.
- Existing artifact route tests still pass.

Optional provider tests:

- Keep Azure Speech smoke test opt-in through `RUN_AZURE_SPEECH_SMOKE=1`.
- Do not require Azure OpenAI network tests in the standard suite.

## Phased Implementation Proposal

### Phase 1: Settings Contract And Prompt Control

Goal: Add normalized generation settings without changing runtime behavior for default requests.

Scope:

- Add server-side settings normalization.
- Accept `{ topic, settings }` while preserving `{ topic }`.
- Add defaults for:
  - target duration 300 seconds
  - current learner level
  - balanced focus
  - standard repetition
  - standard pause style
- Update prompt and repair prompt builders to use settings.
- Update duration validation to use target-specific bands.
- Echo settings in validation metadata.
- Add focused tests.

Why first:

- It creates the foundation for all controllability work.
- It can be kept backward-compatible.
- It does not require frontend redesign before backend behavior is testable.

### Phase 2: Frontend Controls

Goal: Expose a small, practical set of controls.

Scope:

- Add target duration, learner level, and lesson focus controls.
- Optionally add repetition intensity and pause style under advanced controls.
- Send settings with generation requests.
- Keep topic-only default behavior unchanged for the user.
- Keep Milestone 1 static regression mode.
- Add frontend tests for payload construction and response tolerance.

### Phase 3: Actual Duration Review

Goal: Use probed audio duration as the real duration quality signal.

Scope:

- Add duration review builder after audio package generation.
- Compare target duration to actual MP3 duration.
- Include estimated duration, actual duration, sync duration, and deltas in response diagnostics or validation metadata.
- Add tests around actual duration classification.
- Do not add audio regeneration yet.

### Phase 4: Developer Review Panel

Goal: Make generation quality inspectable.

Scope:

- Add collapsible debug/review panel.
- Surface settings, validation metadata, diagnostics, duration review, warning codes, overlap metrics, and artifact metadata.
- Keep panel read-only.
- Keep normal user flow uncluttered.

### Phase 5: Japanese Naturalness Review

Goal: Improve quality feedback without pretending heuristics are authoritative.

Scope:

- Add naturalness heuristic warnings.
- Add section-level and segment-level review metadata.
- Add manual test checklist for Japanese naturalness.
- Optionally add model-assisted review as a development-mode-only feature.
- Decide later whether review findings should trigger repair.

### Phase 6: Calibration Pass

Goal: Tune duration estimates using observed actual audio duration.

Scope:

- Collect manual sample results across mock and Azure Speech.
- Compare estimated duration to actual MP3 duration.
- Adjust constants or add provider/voice calibration only if data supports it.
- Document observed ratios and recommended defaults.

## Explicit Non-Goals

Milestone 4 should not make these the main goal:

- Persistent lesson library.
- Database schema.
- User accounts.
- Authentication.
- Deployment.
- Hosting.
- Background jobs.
- Streaming generation.
- Public sharing.
- Multi-user collaboration.
- Payment, quotas, or billing.
- Full lesson editor.
- Word-level or phoneme-level synchronization.
- TTS voice marketplace.
- Mobile app packaging.

Milestone 4 may keep compatibility with future versions of these features, but it should not spend the milestone implementing them.

## Acceptance Criteria

Milestone 4 is complete when:

- The default Milestone 3 generation flow still works with only a topic.
- The backend accepts and normalizes generation settings.
- The prompt and repair prompt use target duration, learner level, and lesson focus.
- Target duration validation is no longer hard-coded only to five minutes.
- API responses expose the settings used for generation.
- API responses expose actual audio duration review based on probed MP3 duration.
- The frontend exposes a small set of practical generation controls.
- The frontend includes a read-only debug/review panel for generated lessons.
- Existing playback behavior remains intact:
  - generated MP3 playback
  - synchronized transcript highlighting
  - click-to-seek
  - auto-scroll
  - MP3 download
  - TXT download
- Mock generation and mock speech automated tests pass.
- Existing artifact route and timing-map tests pass.
- Manual testing covers mock speech and Azure Speech.
- Japanese naturalness review has a documented manual checklist.
- Naturalness and quality warnings are treated as review signals, not overconfident hard failures.
- No persistence, deployment, user accounts, or streaming architecture is introduced as a main Milestone 4 deliverable.

## Recommended First Implementation Phase

Start with Phase 1: Settings Contract And Prompt Control.

This phase gives Milestone 4 a stable spine:

- It is low-risk and backward-compatible.
- It preserves the Milestone 3 architecture.
- It makes later UI controls meaningful.
- It lets tests pin down behavior before prompt and frontend work spread out.
- It prepares duration calibration by replacing hard-coded five-minute assumptions with explicit target settings.

After Phase 1, proceed to the frontend controls and actual-duration review before investing heavily in naturalness heuristics. The naturalness work will be much easier to judge once the system can generate comparable lessons under explicit, repeatable settings.
