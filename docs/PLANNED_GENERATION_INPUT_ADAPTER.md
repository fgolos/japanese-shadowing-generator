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
- term pool ← non-empty string terms from `generationBrief.suppliedTerms` and
  `generatedSupportingMaterial.vocabulary`, trimmed and exact-deduplicated
  (first-seen order preserved)
- if any terms remain → `contentSource = "manual_vocabulary_list"`,
  `vocabularyTerms` = newline-joined terms
- otherwise → `contentSource = "free_topic"`, `vocabularyTerms = ""`
- `generationBrief.generationConstraints` is reported as **unapplied** because the
  existing vocabulary generator has no compatible free-form instruction input.

`contentSource` here is an **internal-only compatibility discriminator** that
exists solely to drive the existing vocabulary generator's manual-list vs
free-topic behavior. It is **not** a universal-request content source.

### Transformation drill
- `topic` ← `episodePlan.interpretedGoal`
- `images` ← `normalizedRequest.input.images`, preserved as an **array** and
  deep-copied. The adapter never selects a single image.
- `optionalInstruction` ← composed from `learningTarget`,
  `transformationDimension`, `sourceMaterialSummary`, and each
  `generationConstraint`
- `requiresAnalysis` ← `true`. The adapter does **not** call
  `textbookExerciseAnalyzer` and never fabricates analysis or items; downstream
  analysis remains a separate, later step.

## Grounding provenance

`grounding` carries the plan's provenance forward unchanged (deep-copied):
`mode` ← `episodePlan.groundingMode`, plus the `observedMaterial` and
`generatedSupportingMaterial` containers. No generator currently consumes the
grounding mode; it is preserved for Phase 2B.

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
- `ADAPTER_UNSUPPORTED_MAPPING` — no canonical mapping exists for the format.
- `ADAPTER_UNADAPTABLE_FIELD` — the produced object fails the contract.

## Known unrepresented planner fields

These planner fields cannot yet be expressed by existing generator inputs and are
either reported as unapplied or folded into existing text fields:

- **Vocabulary `generationConstraints`** — reported in `unappliedPlanFields`
  (vocabulary generator has no instruction input).
- **Dialogue / progressive / transformation `generationConstraints`** — folded
  into existing free-form text fields (`learnerBoundaryText`,
  `topicPreferences`, `optionalInstruction`).
- **Grounding mode** — preserved in `grounding` but not yet consumed by any
  generator.

## Phase 2B integration plan (not in this commit)

A later phase would: invoke the planner from a service, pass its validated plan
through this adapter, run any required analysis (for transformation), and route
`generatorInput` to the matching finalized generator — without changing the
finalized generators, the universal request contract, or the episode output
contract.
