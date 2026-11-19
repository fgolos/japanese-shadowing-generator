# AI Episode Planner (Phase 3)

## Scope

Phase 3 implements the **real, multimodal AI episode planner** behind the same
planner interface the rest of the architecture already depends on:

```
{ planEpisode(normalizedRequest) }  ->  { ok: true, plan } | { ok: false, errorCodes, userMessage }
```

The planner semantically understands arbitrary learner input (free-form text
and/or images), inspects every supplied image in order, and produces a strict
`episode_plan_v1` object. It is wired into the runtime:

- It runs inside the planned-episode orchestrator behind
  `POST /api/generate-episode` (the only generation endpoint; the legacy
  `/api/generate-lesson` route is retired).
- The deterministic `mockEpisodePlanner.js` remains available for tests and
  local development (`EPISODE_PLANNER_MODE=mock`).
- The orchestrator (`plannedEpisodeGenerationOrchestrator.js`) consumes
  the AI planner as a **drop-in replacement** for the mock planner, with **no
  modification** to the orchestrator or executor.

## Modules

- `server/generation/episodePlannerPromptBuilder.js` — builds the system and
  user prompts from a normalized request and the practice-format registry.
- `server/generation/episodePlannerProviderAdapter.js` — performs exactly one
  multimodal provider call per invocation and returns raw model output plus safe
  provider metadata.
- `server/generation/aiEpisodePlanner.js` — orchestrates normalize → prompt →
  provider call → strict local parse/validate → bind, behind `planEpisode`. A
  rejected answer is asked for again, with the validator's findings, up to a
  bounded number of attempts.

## Injection boundary

`createAiEpisodePlanner(env, options)` injects every collaborator so the planner
can be tested without a network:

- `options.provider` — `{ generateEpisodePlan({ systemPrompt, userPrompt, images }) }`
  (defaults to `createEpisodePlannerProviderAdapter(env)`).
- `options.promptBuilder` — defaults to `buildEpisodePlannerPrompt`. It is called
  as `promptBuilder(normalizedRequest)` for the first attempt and as
  `promptBuilder(normalizedRequest, { rejectedPlanProblems })` for a repeat.
- `options.normalizeRequest` — defaults to `normalizeEpisodeInputRequest`.
- `options.validatePlan` — defaults to `validateEpisodePlan`.

`planEpisode` is **always async** and always awaits the provider.

## Explicit vs. auto

- When `practiceFormat` names an explicit enabled format, the planner instructs
  the model to keep that format and the strict contract rejects any plan that
  re-selects a different format (`EPISODE_PLAN_FORMAT_MISMATCH`). There is **no**
  successful fallback to another format.
- When `practiceFormat` is `auto`, the model may select any enabled format. The
  application performs **no** semantic selection of its own: there is no keyword
  table, regex, script detection, line counting, image counting, filename
  inspection, or vocabulary matching anywhere in the planner. The selected
  format comes solely from validated model output.

The planner also binds the validated plan to the request:
`plan.requestedPracticeFormat` must equal the normalized `practiceFormat`, else
`AI_EPISODE_PLANNER_REQUEST_PLAN_MISMATCH`.

## Semantic guidance, grounding, and provenance

The prompt presents each enabled format's `purpose`, `suitableActivity`,
pedagogical selection guidance, and its exact `generationBrief` schema (derived
from `GENERATION_BRIEF_CONTRACTS`, not a duplicated registry). The model must:

- choose a `groundingMode` (`source_bound`, `source_plus_generated`, or
  `topic_inspired`); and
- distinguish material it actually **observed** in the input (`observedMaterial`)
  from any supporting material it **generated** (`generatedSupportingMaterial`).
  Under `source_bound`, generated material must be empty.

All of these are enforced locally by `validateEpisodePlan`.

Not every format supports every mode. The plan contract accepts all three modes
structurally, but the **execution** grounding gate (`groundingPolicy.js`) enforces
a per-format capability matrix and rejects an unsupported combination. The
truthful matrix is: `transformation_drill` and `textbook_exercise_drill` support
`source_bound` (image only) and `topic_inspired`; `vocabulary_drill` supports
`source_bound` (manual term list) and `topic_inspired`; `progressive_sentence_drill`
and `dialogue_practice` support `topic_inspired` only. No format currently supports
`source_plus_generated` at execution. The planner prompt renders this matrix so the
model does not propose an unsupported mode.

## Multimodal transport and provider support

The provider adapter reuses the existing provider plumbing
(`buildAzureChatCompletionsUrl`, `getProviderName`, `isAzureResponsesUrl`) and is
selected via `MODEL_PROVIDER`:

- `azure_openai` — supports **text + images**. Azure Chat Completions sends a
  system message and a user message whose content is the user prompt followed,
  per image, by a `"Image N of M follows."` text part and an `image_url` part
  (zero images → a plain string). Azure Responses uses `input_text` /
  `input_image` parts. Temperature is `0.1`.
- `openai_compatible` — **text-only**. If any image is supplied the adapter
  fails with `EPISODE_PLANNER_PROVIDER_MULTIMODAL_UNSUPPORTED` **before** any
  network call.

Images are always forwarded in their original order. Prompts and image data URLs
are never logged; `DEBUG_MODEL_PROMPTS` is intentionally not reused here.

## Input limits

Enforced **before** any network call (no truncation, no dropping):

- `EPISODE_PLANNER_MAX_IMAGES` (default `6`)
- `EPISODE_PLANNER_MAX_TOTAL_IMAGE_BYTES` (default `20971520` = 20 MiB; estimated
  from base64 length without a full decode)
- `EPISODE_PLANNER_MAX_TEXT_CHARS` (default `30000`)

Exceeding any limit yields `EPISODE_PLANNER_PROVIDER_INPUT_TOO_LARGE` and makes
zero provider calls. Timeout is `EPISODE_PLANNER_TIMEOUT_MS`, else
`REQUEST_TIMEOUT_MS`, else `45000` ms.

## Strict local validation, no local repair, bounded re-asking

An answer is either accepted exactly as the model wrote it or rejected. There is
**no** JSON repair, no broad extraction, and no coercion. For each attempt
`planEpisode`:

1. Builds the prompt (a thrown builder becomes a sanitized failure).
2. Calls the provider once, always awaited.
3. Rejects empty output (`AI_EPISODE_PLANNER_RESPONSE_EMPTY`).
4. Strips only a single outer markdown fence (no first-`{`/last-`}` search).
5. Runs `JSON.parse` once (`AI_EPISODE_PLANNER_RESPONSE_INVALID_JSON` on failure —
   prose mixed with JSON and trailing tokens are rejected, not repaired).
6. Validates against the strict local contract
   (`AI_EPISODE_PLANNER_PLAN_INVALID` plus the sanitized contract codes).
7. Binds the validated plan to the request.

The request itself is normalized and validated once, before the first attempt.

### Re-asking after a rejected answer

When steps 3 to 7 reject an answer, the planner asks the model again. The repeat
request is complete (same system prompt, same source text, same images) and its
user prompt gains a `CORRECTION REQUIRED` block listing what the validator
found, for example that two keys must be sent together. The model plans again
from the source; its previous answer is not sent back.

- `EPISODE_PLANNER_MAX_ATTEMPTS` (default `3`) is the total number of provider
  calls for one request, the first included. Set it to `1` to disable re-asking.
  A repeat is a paid call and happens only after a rejection.
- Only a rejected **answer** is asked for again. A provider failure (transport,
  timeout, configuration, input too large) and a thrown validator end planning
  at once.
- When every attempt is rejected, the failure reports the last rejection.
- The correction block is written by the application. A key the model invented
  is quoted back only if it is a plain identifier, each problem is flattened to
  one bounded line, and the list is capped, so the model's own text cannot pose
  as instructions in the next attempt.

### Why a brief was rejected

`EPISODE_PLAN_GENERATION_BRIEF_FIELD_INVALID` covers many different mistakes, so
a rejected generation brief also reports the kind of mistake. The validator
collects every problem in the brief rather than stopping at the first.

| Reason code | Meaning |
| --- | --- |
| `EPISODE_PLAN_BRIEF_UNKNOWN_FIELD` | The brief has a key its format does not define. |
| `EPISODE_PLAN_BRIEF_REQUIRED_FIELD_INVALID` | A required key is missing, empty, or the wrong type. |
| `EPISODE_PLAN_BRIEF_OPTIONAL_FIELD_INVALID` | An optional key is present but holds `null`, an empty list, a placeholder, or an out-of-range value. |
| `EPISODE_PLAN_BRIEF_PAIRED_FIELDS_INCOMPLETE` | Keys that must be sent together were sent only in part (`transformationPatterns` without `examplesPerPattern`, or the reverse). |
| `EPISODE_PLAN_BRIEF_COVERAGE_TOO_LARGE` | Patterns multiplied by examples per pattern exceeds 100. |

### The prompt states every brief rule

The brief schemas in the prompt are rendered from `GENERATION_BRIEF_CONTRACTS`.
A rule the validator enforces must therefore be expressed in that contract (or
its exported limits), not only in validator code, or the model is held to a rule
it was never shown. Required keys are rendered as a JSON object; optional keys
are listed separately beneath it with their value rules, the instruction to
leave an unused key out entirely, and any keys that must be sent together
(`fieldsRequiredTogether`). A test walks the contract and fails if an optional
key or a together-rule is not rendered.

## Safe failures

Every failure returns `{ ok: false, errorCodes, userMessage: "Episode planning
failed." }`. The error-code channel is the **only** failure detail exposed and
every code is reduced to a clean `^[A-Z0-9_]+$` identifier via
`sanitizeErrorCodes`. Failures never include raw provider output, source text,
image data URLs, prompts, response bodies, provider error messages, or stacks.
A thrown provider becomes `AI_EPISODE_PLANNER_PROVIDER_THROWN`; a structured
provider failure becomes `AI_EPISODE_PLANNER_PROVIDER_FAILED` plus the sanitized
provider codes.

## Strict local contract vs. Azure Structured Outputs

The authoritative validation is the **local** `episode_plan_v1` contract. Strict
Azure Structured Outputs (server-side JSON schema enforcement) is intentionally
**not** a hard dependency: it is not uniformly available across providers and
API versions, and relying on it would couple correctness to a specific provider.
The planner therefore validates every field locally regardless of provider, so
the same guarantees hold for any transport.

## Optional smoke test

`tests/generation/azure-episode-planner-smoke.test.js` is discovered by
`npm test` (it matches `tests/generation/*.test.js`), but it stays **skipped**
unless it is explicitly enabled with `RUN_AZURE_EPISODE_PLANNER_SMOKE=1` and
Azure configuration is present. Under the default `npm test` environment **no
paid Azure call happens**. It makes a real, paid Azure call only when manually
enabled. Run it manually:

```powershell
$env:RUN_AZURE_EPISODE_PLANNER_SMOKE = "1"
$env:MODEL_PROVIDER = "azure_openai"
$env:AZURE_OPENAI_ENDPOINT = "https://<resource>.openai.azure.com"
$env:AZURE_OPENAI_DEPLOYMENT = "<deployment>"
$env:AZURE_OPENAI_API_KEY = "<key>"
$env:AZURE_OPENAI_API_VERSION = "2024-10-01-preview"
node --test tests/generation/azure-episode-planner-smoke.test.js
```

It asserts only that a simple `auto` text request returns `ok: true`, a plan that
passes `validateEpisodePlan`, a `requestedPracticeFormat` of `auto`, and an
enabled selected format.

## Selecting the planner at runtime (Phase 4)

Since issue #36 the planner mode normally follows the single `APP_MODE` setting (`mock` = mock planner,
`live` = this AI planner); see [RUSSIAN_CREATION_UX.md](RUSSIAN_CREATION_UX.md). Only the AI planner offers the
four accepted formats to the model (`transformation_drill` and `vocabulary_drill` are retired).

As of Phase 4 the planner is selected at runtime by `EPISODE_PLANNER_MODE`:

- `EPISODE_PLANNER_MODE=mock` (default): the deterministic offline planner.
- `EPISODE_PLANNER_MODE=ai`: this real multimodal AI planner.

The mode is resolved by `server/generation/plannedEpisodeRuntime.js`, which
composes the planner, executor, and orchestrator and is wired into the universal
`POST /api/generate-episode` endpoint. The planner reuses the same Azure OpenAI /
`MODEL_PROVIDER` credentials as finalized generation — there is no separate
planner API key. The mode is **never** inferred from `GENERATION_MODE`, and
`GET /api/runtime-modes` reports it independently as `plannerMode`. An invalid
value is surfaced (it does not silently fall back). See
`docs/PHASE_4_REAL_END_TO_END_TEST.md`.
