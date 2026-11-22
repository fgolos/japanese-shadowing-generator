# Universal Episode Input and AI Planner

Status: Phase 5 / current architecture. The universal episode input contract,
mock planner, real multimodal AI planner (behind the same
`planEpisode(normalizedRequest)` contract), plan-to-generation-input adapter,
planned generation executor, and the planner-aware orchestrator are all
implemented, unit/integration tested, and wired into the runtime behind
`POST /api/generate-episode` — the only generation endpoint. The legacy
content-source generation architecture (the `/api/generate-lesson` route, the
content-source router, and the legacy request adapter) has been retired: the old
route now returns `410 Gone`. The deterministic mock planner remains available
via `EPISODE_PLANNER_MODE=mock`. No network call is made during `npm test` (the
only real Azure call is the opt-in smoke test). See `docs/AI_EPISODE_PLANNER.md`
and `docs/PHASE_5_LEGACY_ARCHITECTURE_REMOVAL.md`.

## Why remove "What are you studying?"

The previous architecture asked the learner to pre-classify their material into a
source category (textbook screenshot, manual grammar point, free topic, manual
vocabulary list). That category then drove rigid routing to a single practice
format.

This forced users to understand internal taxonomy, produced brittle keyword- and
prefix-style inference, and coupled input handling to format selection. It also
made it hard to support arbitrary mixed input (for example, a screenshot plus a
note).

The new model removes the category question entirely. The learner provides
free-form input (text and/or images) and either picks a practice format or lets
the system choose. Understanding the input and choosing a format becomes the
responsibility of an AI planner, not of input parsing code.

## Canonical universal request

There is no `contentSource` field. The canonical request is:

```json
{
  "input": {
    "text": "optional arbitrary free-form text",
    "images": [
      { "mimeType": "image/jpeg", "dataUrl": "..." }
    ]
  },
  "practiceFormat": "auto",
  "targetDurationSec": 300
}
```

Rules (enforced by `server/generation/episodeInputContract.js`):

- The request schema is **strict**. Unknown top-level fields, unknown `input`
  fields, and unknown image fields are rejected
  (`EPISODE_INPUT_UNKNOWN_FIELD`). Legacy/source-category fields such as
  `contentSource`, `topic`, `grammarTarget`, `vocabularyTerms`,
  `generationFormat`, `image`, and `optionalInstruction` are not part of the
  canonical request and are rejected; they are only accepted through
  `legacyEpisodeRequestAdapter.js`.
- `input.text` is optional, but when present it must be a string. Malformed
  typed values (numbers, objects, `null`) are rejected
  (`EPISODE_INPUT_TEXT_INVALID`) rather than silently coerced to `""`.
- `input.images` is always normalized to an array; missing/null becomes `[]`.
- Zero images is valid.
- Supported image MIME types are currently `image/png`, `image/jpeg`,
  `image/webp`.
- Each image `dataUrl` prefix must match its declared `mimeType`
  (`data:<mimeType>;base64,`) and must carry a syntactically valid, non-empty
  base64 payload (valid character set and `% 4` padding). Image bytes are
  **not** decoded.
- At least one non-empty text value **or** one usable image is required.
- `practiceFormat` defaults to `auto` when absent. When present it must be a
  string (`EPISODE_INPUT_PRACTICE_FORMAT_INVALID` otherwise) naming a known,
  currently enabled format. A present `practiceFormat: null` is rejected rather
  than treated as `auto`, and a blank/whitespace-only string is rejected.
- `targetDurationSec` is optional; when present it must be an actual `number`
  equal to exactly one of `180`, `300`, or `420` (the existing
  generation-settings duration bands). Numeric strings (for example `"300"`),
  `null`, and any other value are rejected (`EPISODE_INPUT_TARGET_DURATION_INVALID`)
  rather than coerced. When absent it defaults to `300`.
- Validation is **structural only**. The contract never inspects text using
  keywords, prefixes, regexes, script detection, line counts, or hard-coded
  vocabulary.

## Planner responsibilities

The planner consumes a normalized universal request plus the practice-format
registry and produces an `episode_plan_v1` object that:

- selects one enabled finalized practice format;
- explains the selection (`selectionReason`) and the interpreted learner goal
  (`interpretedGoal`);
- reports a confidence score;
- declares how the output should relate to the supplied material
  (`groundingMode`);
- distinguishes material that was actually supplied (`observedMaterial`) from
  any supporting material the planner generated (`generatedSupportingMaterial`);
- produces a format-specific `generationBrief` for the downstream generator.

## What the planner must NOT do

- It must not invent a lexical/keyword classifier for input.
- It must not select disabled or unknown formats.
- Deterministic validation must not judge Japanese linguistic correctness.
- It must not silently override an explicitly requested format (see below).

## Practice-format registry

Defined in `server/generation/episodePracticeFormatRegistry.js`. The registry is
a pure description of formats for the planner. It does **not** map any input
category or keyword to a format.

Each entry has:

- `id` — stable format identifier;
- `name` — human-facing name;
- `purpose` — why a learner uses it;
- `suitableActivity` — the learning activity it produces;
- `generationBriefSchemaId` — identifier of its format-specific brief contract;
- `enabled` — whether it may currently be selected.

Finalized, enabled formats:

- `transformation_drill`
- `progressive_sentence_drill`
- `dialogue_practice`
- `vocabulary_drill`

A single disabled placeholder (`reserved_future_format`) exists only to make the
enabled-state mechanism observable and testable.

## Planner output schema (`episode_plan_v1`)

```json
{
  "schemaVersion": "episode_plan_v1",
  "requestedPracticeFormat": "auto",
  "selectedPracticeFormat": "progressive_sentence_drill",
  "selectionReason": "Brief user-facing explanation.",
  "confidence": 0.91,
  "interpretedGoal": "What the user appears to want to learn or practise.",
  "titleRu": "Короткое название на русском",
  "groundingMode": "topic_inspired",
  "observedMaterial": {
    "grammarPoints": [],
    "vocabulary": [],
    "examples": [],
    "instructions": []
  },
  "generatedSupportingMaterial": {
    "grammarPoints": [],
    "vocabulary": [],
    "examples": [],
    "instructions": []
  },
  "generationBrief": {
    "kind": "progressive_sentence_drill",
    "...": "format-specific structured data"
  }
}
```

Structural validation (`server/generation/episodePlanContract.js`):

- The plan schema is **strict**: only the documented top-level keys are
  allowed. Any unknown property is rejected (`EPISODE_PLAN_UNKNOWN_FIELD`).
- `requestedFormatUnavailable` is explicitly forbidden and rejected
  (`EPISODE_PLAN_REQUESTED_FORMAT_UNAVAILABLE_FORBIDDEN`); there is no
  successful fallback escape hatch.
- `schemaVersion` must equal `episode_plan_v1`.
- `requestedPracticeFormat` must be `auto` or a known format.
- `selectedPracticeFormat` must be a known **and enabled** format.
- An explicitly requested (non-`auto`) format must remain selected; any
  mismatch is rejected (`EPISODE_PLAN_FORMAT_MISMATCH`).
- `selectionReason` and `interpretedGoal` must be non-empty.
- `titleRu` is optional and cosmetic; any value is accepted (a missing or unusable one never rejects the plan). It is
  the episode's short Russian name (target: up to 40 characters). Whether the text is usable is decided when the
  episode is named, see [Episode names](#episode-names).
- `confidence` must be a number in `[0, 1]`.
- `groundingMode` must be a valid grounding mode.
- `observedMaterial` and `generatedSupportingMaterial` must each be objects
  containing exactly the arrays `grammarPoints`, `vocabulary`, `examples`, and
  `instructions`. Extra keys are rejected.
- `generationBrief` must be a discriminated, format-specific object whose
  `kind` equals `selectedPracticeFormat` (see below).

### Episode names

Every automatically named episode gets a short Russian name (`server/generation/episodeDisplayTitle.js`), the same one
in the Windows library, card, player and publication, and on the iPhone:

1. The planner proposes `titleRu`. It is used when it is natural Russian (Cyrillic, no English clause, at most 60
   characters; the prompt asks for 40). Japanese phrases and names in Latin letters are fine.
2. Otherwise (English, too long, missing, the mock planner) it is replaced by a Russian label from the practice format
   and the explicit lesson number of the request, for example «Диалог по уроку 25» or «Практика речи».
3. After generation the orchestrator writes the name into the episode (`episode.title`) and into
   `validationMeta.displayTitle`; the library stores it as the episode's generated name
   (`hasGeneratedDisplayName`). The audio, its timings and the topic are not touched. The first line of the exported
   script text (`lesson.txt`) is still the generator's own title.
4. A name the owner typed (rename) is stored as a custom name and always wins: regenerating, restoring a previous
   version, publishing and reopening never replace it. Episodes saved before this change keep their names.

### Grounding modes

- `source_bound` — output must stay strictly within supplied material.
  Because nothing new may be introduced, every `generatedSupportingMaterial`
  array must be empty; a non-empty array is rejected
  (`EPISODE_PLAN_SOURCE_BOUND_GENERATED_NOT_EMPTY`).
- `source_plus_generated` — output grounds in supplied material but may add
  supporting generated content. Structurally permissive.
- `topic_inspired` — supplied material is used as inspiration for a broader
  episode. Structurally permissive.

These modes are validated **structurally** at the plan/contract layer. Whether a
given format actually supports a given mode is a separate, stricter check enforced
at **execution** by `groundingPolicy.js`. The truthful per-format matrix is:
`transformation_drill` / `textbook_exercise_drill` → `source_bound` (image only) +
`topic_inspired`; `vocabulary_drill` → `source_bound` (manual term list) +
`topic_inspired`; `progressive_sentence_drill` / `dialogue_practice` →
`topic_inspired` only. No format currently supports `source_plus_generated` at
execution, so a plan that structurally validates with an unsupported mode is still
rejected before generation runs.

### Material provenance

The plan separates two material containers so downstream stages know what was
actually provided versus what the planner added:

- `observedMaterial` — material the planner observed in the supplied input.
- `generatedSupportingMaterial` — additional supporting material the planner
  generated. Under `source_bound` grounding this must be empty.

Both use the same array fields: `grammarPoints`, `vocabulary`, `examples`,
`instructions`.

## Format-specific generation briefs

The `generationBrief` is a **discriminated union**: every brief carries a `kind`
discriminator equal to `selectedPracticeFormat`, and its required fields depend
on that `kind` (enforced by `GENERATION_BRIEF_CONTRACTS` in
`episodePlanContract.js`). Required string fields must be non-empty strings,
required array fields must be present arrays, and `generationConstraints` must
be an array of non-empty strings. Unknown brief fields are rejected. They are
not yet adapted into existing generator inputs.

1. `transformation_drill` (`kind: "transformation_drill"`)
   - `learningTarget`
   - `transformationDimension`
   - `sourceMaterialSummary`
   - `generationConstraints`

2. `progressive_sentence_drill` (`kind: "progressive_sentence_drill"`)
   - `targetStructureOrGoal`
   - `progressionObjective`
   - `sourceMaterialSummary`
   - `generationConstraints`

3. `dialogue_practice` (`kind: "dialogue_practice"`)
   - `scenario`
   - `communicativeObjective`
   - `targetLanguageOrMaterial`
   - `generationConstraints`

4. `vocabulary_drill` (`kind: "vocabulary_drill"`)
   - `vocabularySelectionObjective`
   - `suppliedVocabularyItems` — an ordered array of `{ value, mode }` entries
     where `mode` is `"exact_term"` or `"requested_concept"`. The item count and
     order are authoritative and the interleaving of the two modes is preserved.
   - `topicOrSourceScope`
   - `generationConstraints`

## Explicit-format behaviour

When a request names an explicit enabled format, the plan must keep that format
selected. There is **no** successful fallback: an explicit format that the
planner cannot honor must be surfaced as a planner failure (after bounded
retries), never as a plan that quietly selects a different format. Any mismatch
is rejected (`EPISODE_PLAN_FORMAT_MISMATCH`), and the former
`requestedFormatUnavailable` escape hatch has been removed and is now rejected
(`EPISODE_PLAN_REQUESTED_FORMAT_UNAVAILABLE_FORBIDDEN`).

## Auto behaviour

When `practiceFormat` is `auto`, the planner may select any enabled finalized
format. In the real planner this selection is performed by AI using the registry
descriptions. The deterministic mock planner does not simulate that
understanding; for `auto` it returns one neutral configurable default format.

## Failure and retry model

- Input validation failures return a structural error code and a user message;
  they are not retried automatically.
- Planner output that fails structural validation is treated as a planner
  failure. The orchestration layer (a later phase) may retry the planner a
  bounded number of times before surfacing an error.
- Deterministic validation never evaluates linguistic correctness; that remains
  the job of the existing per-format reviewers/validators after generation.

## Legacy migration path

The existing `contentSourcePracticeRouter.js` is **not** removed in this phase.
A separate boundary module, `server/generation/legacyEpisodeRequestAdapter.js`,
documents and provides the structural mapping from legacy requests to the
universal request:

- `legacy.grammarTarget` / `legacy.topic` -> `universal.input.text`
- `legacy.image` (single) -> `universal.input.images[]` (0 or 1)
- `legacy.practiceFormat` -> `universal.practiceFormat` (or `auto`)
- `legacy.settings.targetDurationSec` -> `universal.targetDurationSec` (only
  when it is a supported band value of `180`, `300`, or `420`; unsupported
  values are dropped so the universal default applies)
- `legacy.contentSource` -> dropped (the planner infers intent)

The adapter is a thin structural mapping. It must never become the planner and
must not select a format based on content.

## Phased implementation roadmap

- Phase 1 (done): contracts, registry, mock planner, legacy adapter
  boundary, documentation, unit tests. No UI changes; planner not connected; no
  real AI call.
- Phase 2A (done): deterministic, runtime-inert plan-to-generation-input
  adapter (`episodePlanToGenerationInputAdapter.js`) plus the strict
  `planned_generation_input_v1` contract
  (`plannedGenerationInputContract.js`). Pure translation only; nothing wired to
  generation.
- Phase 2B (done): an **internal** planner-aware orchestration pipeline
  (`plannedEpisodeGenerationOrchestrator.js`) that runs
  `universal request → normalize/validate → planner → validate plan → adapt →
  validate planned input → executor → existing generateLessonService`. The
  executor (`plannedGenerationExecutor.js`) is the only boundary that invokes
  the finalized generation service (via dependency injection). Finalized
  generators, prompt builders, episode output contracts, audio, artifacts, the
  source-category router, and the HTTP API/UI are all untouched. See
  `docs/PLANNED_EPISODE_GENERATION_ORCHESTRATOR.md`.
- Phase 3 (done): the real multimodal AI planner
  (`server/generation/aiEpisodePlanner.js`) implemented behind the same
  `planEpisode(normalizedRequest)` contract, with its own prompt builder
  (`episodePlannerPromptBuilder.js`) and provider adapter
  (`episodePlannerProviderAdapter.js`). The orchestrator consumes it as a
  drop-in replacement for the mock planner with no modification. The mock
  planner remains for tests and local development. No HTTP/UI wiring. See
  `docs/AI_EPISODE_PLANNER.md`.
- Phase 4 (done): connect the universal pipeline end to end. A configurable
  planned-episode runtime (`server/generation/plannedEpisodeRuntime.js`) composes
  the planner (`EPISODE_PLANNER_MODE` = `mock` | `ai`, never inferred from
  `GENERATION_MODE`), the executor, and the orchestrator, and is wired into the
  HTTP server. The new `POST /api/generate-episode` endpoint accepts the
  canonical universal request (`input.text` + `input.images[]`, Auto-or-explicit
  `practiceFormat`, `targetDurationSec`), supports `?streamProgress=1` NDJSON
  progress, finalizes results, generates real audio/artifacts, and saves to the
  library. The browser **Generate Episode** view now uses a single free-form
  "What would you like to practise?" field plus one optional reference image (the
  API accepts multiple images; the browser is limited to one). `GET
  /api/runtime-modes` reports planner, generation, and speech modes
  independently. Legacy `POST /api/generate-lesson` remains operational and
  unchanged. The finalized generators, prompt builders, episode output
  contracts, the planner/orchestrator/executor contracts, audio, artifact store,
  and library store were not modified. See
  `docs/PHASE_4_REAL_END_TO_END_TEST.md`.
- Phase 5: migrate legacy callers through the adapter and retire the
  source-category router and the legacy `POST /api/generate-lesson` endpoint once
  parity is confirmed.
