# Universal Episode Input and AI Planner

Status: Phase 1 (contracts and mock planner only). The generation UI and the
existing finalized generators are unchanged. The planner is not yet connected to
generation, and no real AI provider call is made.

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

- `input.text` is optional.
- `input.images` is always normalized to an array; missing/null becomes `[]`.
- Zero images is valid.
- Supported image MIME types are currently `image/png`, `image/jpeg`,
  `image/webp`.
- At least one non-empty text value **or** one usable image is required.
- `practiceFormat` defaults to `auto`. An explicit value must be a known,
  currently enabled format.
- `targetDurationSec` is optional; when present it must be a positive number.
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
- summarizes any observed material (`observedMaterial`);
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
  "groundingMode": "source_plus_generated",
  "observedMaterial": {
    "grammarPoints": [],
    "vocabulary": [],
    "examples": [],
    "instructions": []
  },
  "generationBrief": {
    "...": "format-specific structured data"
  }
}
```

Structural validation (`server/generation/episodePlanContract.js`):

- `schemaVersion` must equal `episode_plan_v1`.
- `requestedPracticeFormat` must be `auto` or a known format.
- `selectedPracticeFormat` must be a known **and enabled** format.
- `selectionReason` and `interpretedGoal` must be non-empty.
- `confidence` must be a number in `[0, 1]`.
- `groundingMode` must be a valid grounding mode.
- `observedMaterial` must contain the arrays `grammarPoints`, `vocabulary`,
  `examples`, `instructions`.
- `generationBrief` must be an object.

### Grounding modes

- `source_bound` — output must stay strictly within supplied material.
- `source_plus_generated` — output grounds in supplied material but may add
  supporting generated content.
- `topic_inspired` — supplied material is used as inspiration for a broader
  episode.

## Format-specific generation briefs

Lightweight documented contracts (field identifiers listed in
`GENERATION_BRIEF_FIELD_CONTRACTS`). They are not yet adapted into existing
generator inputs.

1. `transformation_drill_brief_v1`
   - `learningTarget`
   - `transformationDimension`
   - `sourceMaterialSummary`
   - `generationConstraints`

2. `progressive_sentence_drill_brief_v1`
   - `targetStructureOrGoal`
   - `progressionObjective`
   - `sourceMaterialSummary`
   - `generationConstraints`

3. `dialogue_practice_brief_v1`
   - `scenario`
   - `communicativeObjective`
   - `targetLanguageOrMaterial`
   - `generationConstraints`

4. `vocabulary_drill_brief_v1`
   - `vocabularySelectionObjective`
   - `suppliedTerms`
   - `topicOrSourceScope`
   - `generationConstraints`

## Explicit-format behaviour

When a request names an explicit enabled format, the plan must keep that format
selected. The only allowed exception is when the planner explicitly reports it
could not honor the request by setting `requestedFormatUnavailable: true`.
Otherwise a mismatch is rejected (`EPISODE_PLAN_FORMAT_MISMATCH`).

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
- `legacy.settings.targetDurationSec` -> `universal.targetDurationSec`
- `legacy.contentSource` -> dropped (the planner infers intent)

The adapter is a thin structural mapping. It must never become the planner and
must not select a format based on content.

## Phased implementation roadmap

- Phase 1 (this change): contracts, registry, mock planner, legacy adapter
  boundary, documentation, unit tests. No UI changes; planner not connected; no
  real AI call.
- Phase 2: connect the planner output to a generation-brief adapter that
  translates briefs into existing generator inputs (without changing finalized
  output formats).
- Phase 3: implement the real AI planner provider behind the same contract.
- Phase 4: update the generation UI to drop "What are you studying?" and use the
  universal input plus `auto`.
- Phase 5: migrate legacy callers through the adapter and retire the
  source-category router once parity is confirmed.
