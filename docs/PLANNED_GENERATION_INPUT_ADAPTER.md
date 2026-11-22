# Planned Generation Input Adapter (Phase 2A)

## Scope

Phase 2A adds a deterministic, **runtime-inert** boundary between the universal
episode planner (`episode_plan_v1`) and the existing finalized generators. It
consists of two new modules plus their tests:

- `server/generation/plannedGenerationInputContract.js` — defines and validates
  the strict `planned_generation_input_v1` discriminated union.
- `server/generation/episodePlanToGenerationInputAdapter.js` — deterministically
  translates a validated plan (plus the normalized request it was planned from)
  into a `planned_generation_input_v1` object.

Nothing here is wired into `/api/generate-lesson`. The adapter does **not** call
any provider, analyzer, generator, audio, or artifact service. It only produces a
validated data structure that a future Phase 2B would feed to the generators.

## Hard boundary rules

- **No lexical classification anywhere.** Neither the contract nor the adapter
  inspects text using keywords, regexes, prefixes, intent detection, script
  detection, line counts, or vocabulary lists.
- **The mapping is chosen only from `episodePlan.selectedPracticeFormat`.** The
  adapter never changes the selected format and never re-derives a format from
  request text.
- **The plan is bound to its request.** The plan's `requestedPracticeFormat`
  must exactly equal the request's normalized `practiceFormat`. An `auto` plan
  paired with an explicit request, an explicit plan paired with an `auto`
  request, and two different explicit formats are all rejected with
  `ADAPTER_PLAN_REQUEST_MISMATCH`.
- **No mutation.** The adapter never mutates either argument. It re-validates the
  request through the normalizer (yielding a fresh copy) and deep-copies all plan
  material it carries forward.
- **No silent field loss.** Any planner field that cannot be represented by an
  existing generator input is reported in
  `adaptationDiagnostics.unappliedPlanFields` rather than dropped.

## Format → canonical episode type mapping

| Planner practice format        | Canonical episode type        |
| ------------------------------ | ----------------------------- |
| `transformation_drill`         | `transformation_drill`        |
| `progressive_sentence_drill`   | `progressive_grammar_drill`   |
| `dialogue_practice`            | `dialogue_practice`           |
| `vocabulary_drill`             | `vocabulary_drill`            |

This table is the single source of truth, exported as
`FORMAT_TO_CANONICAL_EPISODE_TYPE` from the contract. The contract rejects any
`canonicalEpisodeType` that does not match the selected format.

## Format-specific generator-input mappings

### Dialogue practice
- `topic` ← `generationBrief.scenario`
- `grammarFocus` ← `generationBrief.targetLanguageOrMaterial`
- `learnerBoundaryText` ← `generationBrief.communicativeObjective` plus each
  `generationConstraint` (newline-joined)
- `bannedConcepts` ← `[]` (no plan source)

### Progressive sentence drill
- `topic` ← `episodePlan.interpretedGoal`
- `grammarTarget` ← `generationBrief.targetStructureOrGoal`
- `learnerLevel` ← normalized `settings.learnerLevel`
- `topicPreferences` ← `progressionObjective`, `sourceMaterialSummary`, and each
  `generationConstraint`, each carried with a clear descriptive prefix

### Vocabulary drill
- `topic` ← `generationBrief.topicOrSourceScope`
- `learnerLevel` ← normalized `settings.learnerLevel`
- vocabulary items ← the ordered `generationBrief.suppliedVocabularyItems`
  array, each entry `{ value, mode }` where `mode` is `"exact_term"` or
  `"requested_concept"`. Item count and order are authoritative and the original
  interleaving of the two modes is preserved exactly. Values are trimmed; a
  duplicate value fails closed deterministically (no silent discard). The
  application performs **no language detection** on the values.
- if any items remain → `contentSource = "manual_vocabulary_list"`,
  `vocabularyTerms` = newline-joined values, `vocabularyItemModes` = the parallel
  array of per-item modes (aligned 1:1 with `vocabularyTerms`)
- otherwise → `contentSource = "free_topic"`, `vocabularyTerms = ""`
- `generationBrief.vocabularySelectionObjective` and
  `generationBrief.generationConstraints` are reported as **unapplied** because
  the existing vocabulary generator has no compatible free-form field for them.

`contentSource` here is an **internal-only compatibility discriminator** that
exists solely to drive the existing vocabulary generator's manual-list vs
free-topic behavior. It is **not** a universal-request content source.

#### Vocabulary term capacity

The adapter enforces the finalized vocabulary generator's content-volume term
capacity for the selected `practiceLength`. After trimming and exact-deduplicating
the term pool, a term count that exceeds capacity fails adaptation with
`ADAPTER_VOCABULARY_CAPACITY_EXCEEDED` and deterministic diagnostics
(`{ suppliedCount, capacity, practiceLength }`). Terms are never truncated or
silently discarded. The capacity mapping lives in **one shared compatibility
module**, `server/generation/generatorCompatibilityProfiles.js`, whose
`getVocabularyTermCapacity(practiceLength)` helper mirrors the shared vocabulary
content profile in `drillCoreProfiles.js`:

| `practiceLength` | term capacity |
| ---------------- | ------------- |
| `short`          | `5`           |
| `normal`         | `7`           |
| `long`           | `10`          |

A legacy `targetDurationSec` maps to a `practiceLength` (`180 -> short`,
`300 -> normal`, `420 -> long`) before capacity is resolved. This single source of
truth is consumed by **both** the adapter and the `planned_generation_input_v1`
contract, mirroring `vocabularyDrillGenerator.resolveItemProfile` /
`vocabularyDrillPromptBuilder`. **Any later phase must keep this compatibility
profile aligned with the generator profile.**

### Transformation drill
- `topic` ← `episodePlan.interpretedGoal`
- `images` ← `normalizedRequest.input.images`, preserved as an **array** and
  deep-copied. The adapter never selects a single image. The planned-input
  contract validates every image with the **shared** strict normalized-image
  validator exported from `episodeInputContract.js`
  (`isStructurallyValidNormalizedImage`), so the same supported MIME types,
  matching data-URL prefix, and valid base64 syntax apply here as for universal
  requests.
- `optionalInstruction` ← composed from `learningTarget`,
  `transformationDimension`, `sourceMaterialSummary`, and each
  `generationConstraint`
- `requiresAnalysis` ← `true`. The adapter does **not** call
  `textbookExerciseAnalyzer` and never fabricates analysis or items; downstream
  analysis remains a separate, later step.

## Planning metadata

The planned input carries a strict `planningMetadata` object populated directly
from the validated plan:

```
{
  requestedPracticeFormat,
  selectionReason,
  confidence,
  interpretedGoal,
  titleRu        // optional, only when the plan has it
}
```

This preserves planner provenance that has no generator-input home, so it is
never silently lost.

## Cross-field contract invariants

`validatePlannedGenerationInput` enforces, in addition to per-field shape:

- `settings.targetDurationSec === targetDurationSec`
  (`PLANNED_INPUT_DURATION_MISMATCH`).
- `settings.practiceLength === practiceLength`
  (`PLANNED_INPUT_PRACTICE_LENGTH_MISMATCH`). The top-level `practiceLength`
  (`short` | `normal` | `long`) is required and selects the content volume.
- For `progressive_sentence_drill` and `vocabulary_drill`,
  `generatorInput.learnerLevel === settings.learnerLevel`
  (`PLANNED_INPUT_LEARNER_LEVEL_MISMATCH`).
- When `grounding.mode === "source_bound"`, every
  `generatedSupportingMaterial` array must be empty
  (`PLANNED_INPUT_SOURCE_BOUND_GENERATED_NOT_EMPTY`).
- **Standalone vocabulary capacity.** When `selectedPracticeFormat ===
  "vocabulary_drill"` and `generatorInput.contentSource ===
  "manual_vocabulary_list"`, the contract independently re-parses
  `generatorInput.vocabularyTerms` with the finalized
  `parseManualVocabularyList` and enforces the shared per-duration capacity
  (`getVocabularyTermCapacity`). An empty parse fails with
  `PLANNED_INPUT_GENERATOR_INPUT_FIELD_INVALID`; an over-capacity parse fails
  with `PLANNED_INPUT_VOCABULARY_CAPACITY_EXCEEDED`. This makes the contract
  self-sufficient: it never accepts an input the finalized vocabulary generator
  is structurally guaranteed to reject, even without the adapter.
- **Requested/selected format consistency.** In `planningMetadata`, a
  `requestedPracticeFormat` other than `"auto"` must be a **known and currently
  enabled** format (`PLANNED_INPUT_PLANNING_METADATA_INVALID` otherwise) and must
  exactly equal `selectedPracticeFormat`
  (`PLANNED_INPUT_REQUESTED_SELECTED_FORMAT_MISMATCH` otherwise). An explicit
  request can never be silently re-selected to a different format.

## Grounding provenance

`grounding` carries the plan's provenance forward unchanged (deep-copied):
`mode` ← `episodePlan.groundingMode`, plus the `observedMaterial` and
`generatedSupportingMaterial` containers.

The planned generation executor forwards this `grounding` block unchanged into
the common generation service input, where it is **enforced** as an execution
contract by `server/generation/groundingPolicy.js`. The policy module holds a
per-format capability matrix (supported modes, whether supplied source items are
mandatory, whether generated content is permitted, exact-preservation
requirements). At the service gate, `enforceGrounding` fails closed before
generation when the mode is missing/invalid/unsupported for the format, when
`source_bound` carries non-empty generated material, or when `source_bound`
lacks authoritative supplied source items. Safe scalar provenance counts
(`grounding_mode`, supplied/generated item counts) are surfaced in diagnostics.

## Settings

`settings` is `DEFAULT_GENERATION_SETTINGS` merged with the request's chosen
`targetDurationSec`. The result is a **fully normalized** settings object (all
five keys, valid values). The contract requires `settings` to already equal the
output of `validateAndNormalizeGenerationSettings`, so nothing is silently filled
in.

## Diagnostics and error handling

`adaptationDiagnostics` records `appliedPlanFields`, `unappliedPlanFields`, and
`warnings`. After building the object, the adapter re-validates it through
`validatePlannedGenerationInput` as a safety net; if any planner field cannot be
represented faithfully, it returns a deterministic
`ADAPTER_UNADAPTABLE_FIELD` failure rather than emitting a malformed object.

Adapter error codes:

- `ADAPTER_REQUEST_INVALID` — the normalized request fails re-validation.
- `ADAPTER_PLAN_INVALID` — the episode plan fails `validateEpisodePlan`.
- `ADAPTER_PLAN_REQUEST_MISMATCH` — the plan's `requestedPracticeFormat` does not
  match the request's `practiceFormat`.
- `ADAPTER_UNSUPPORTED_MAPPING` — no canonical mapping exists for the format.
- `ADAPTER_VOCABULARY_CAPACITY_EXCEEDED` — the manual vocabulary term count
  exceeds the duration capacity (with `{ suppliedCount, capacity,
  targetDurationSec }` diagnostics).
- `ADAPTER_UNADAPTABLE_FIELD` — the produced object fails the contract.

## Field accounting

The `targetDurationSec` carried at the top level comes from the **request**, not
the plan, and is therefore intentionally **not** listed as an applied plan
field. Every episode-plan field and every format-specific brief field is either
preserved in the planned input, folded into `generatorInput`, or listed in
`adaptationDiagnostics.unappliedPlanFields`. Nothing silently disappears.

Plan-level fields (always applied): `requestedPracticeFormat`,
`selectedPracticeFormat`, `selectionReason`, `confidence`, `interpretedGoal`,
`groundingMode`, `observedMaterial`, `generatedSupportingMaterial`. `titleRu` is
applied (into `planningMetadata`) whenever the plan carries it.

## Known unrepresented planner fields

These planner fields cannot yet be expressed by existing generator inputs and are
either reported as unapplied or folded into existing text fields:

- **Vocabulary `generationConstraints`** — reported in `unappliedPlanFields`
  (vocabulary generator has no instruction input).
- **Vocabulary `vocabularySelectionObjective`** — reported in
  `unappliedPlanFields` (no compatible finalized-generator field).
- **Dialogue / progressive / transformation `generationConstraints`** — folded
  into existing free-form text fields (`learnerBoundaryText`,
  `topicPreferences`, `optionalInstruction`).
- **Grounding mode** — preserved in `grounding` but not yet consumed by any
  generator.

## Phase 2B integration (implemented separately)

Phase 2B now consumes this adapter from an **internal** planner-aware
orchestrator (`plannedEpisodeGenerationOrchestrator.js`) and a planned generation
executor (`plannedGenerationExecutor.js`). The orchestrator invokes the planner,
passes its validated plan through this adapter, re-validates the resulting
`planned_generation_input_v1`, and the executor deterministically translates it
into the existing `generateLessonService` input (the only boundary that calls the
finalized generators). This is wired **only internally** — it does not change the
finalized generators, the universal request contract, the episode output
contract, or the HTTP API/UI. See
`docs/PLANNED_EPISODE_GENERATION_ORCHESTRATOR.md`.
