# Milestone 2 Result

## Scope confirmation

Implemented:

- real structured script generation flow via server-side adapter
- local mock generation mode (`GENERATION_MODE=mock`)
- server-side JSON Schema + Ajv and layered validation
- one repair attempt maximum
- generated transcript rendering in frontend
- same-origin local Node server serving frontend + API

Not implemented (by scope):

- TTS
- generated audio
- audio assembly
- synchronization for generated lessons
- lesson persistence/library
- authentication
- cloud deployment
- Milestone 3 functionality

## Architecture implemented

Single Node server:

- serves static frontend from `learning-app/`
- exposes `GET /api/health`
- exposes `POST /api/generate-lesson`
- serves frontend/API same-origin for Milestone 2 development
- keeps byte-range static serving support (M1 regression path compatibility)

Milestone 1 static regression path remains available with:

- `npx serve learning-app`

## Provider adapter behavior

Implemented adapter contract:

- `generateStructuredLesson(input)`
- `repairStructuredLesson(input, validationErrors, rawOutput)`

Mock mode behavior:

- deterministic fixture routing
- valid fixture
- malformed fixture
- repair-success fixture
- repair-failure fixture
- duration-repairable fixture for one-repair scenario

Real mode behavior:

- server-side request only
- credentials from env vars (`MODEL_BASE_URL`, `MODEL_API_KEY`, `MODEL_NAME`)
- request timeout (`REQUEST_TIMEOUT_MS`)
- JSON-only handling
- markdown-fence stripping before parsing
- no secrets in logs
- no full prompts/model outputs in normal logs

## Lesson schema implementation

Machine-readable schema:

- JSON Schema file: `server/generation/schema/lesson.schema.json`
- Ajv runtime validator: `server/generation/validators/schemaValidator.js`
- same schema used by runtime validation and tests

Contract enforcement includes:

- fixed section type enums
- fixed `chunkType` and `practiceMode` enums
- `repeatCount` authoring metadata
- `pauseAfterMs` range `0..4000`
- `synthesisSpeed` range `0.75..1.25`
- globally unique section and segment IDs
- no model-generated `visibleLabel`
- model-generated `estimatedDurationSec` ignored

## Topic handling in Milestone 2

- `requestedTopic` is preserved as the source-of-truth request context and returned in `validationMeta`.
- `lesson.topic` is retained as descriptive model metadata and does not replace `requestedTopic`.
- Topic relevance is controlled primarily through prompt constraints and user review.
- Exact semantic relevance is not deterministically validated in Milestone 2.

## Pedagogical progression model

Prompt design now emphasizes one coherent learning sequence:

- one main context/theme across all sections
- controlled examples in `short_practice`
- reuse and expansion in `expanded_practice`
- deliberate reinforcement in `repeat_after`
- connected flow in `shadowing`
- recap-style connected discourse in `natural_speed`

Prompt-level reuse targets are guidance (not hard failures):

- expanded_practice reuse target: >= 70%
- repeat_after reuse target: >= 80%
- shadowing reuse target: >= 70%
- natural_speed reuse target: >= 80%

## Validation boundaries (hard vs warning)

Hard validation (objective):

- JSON/schema validity
- required sections and order
- unique IDs
- Japanese-dominant spoken text and contamination checks
- enum/range checks
- no spoken numbering labels
- introduction segment count `1..2`
- natural_speed segment count `2..4`
- empty/refusal output handling
- severe duration failures

Warning-only quality checks (non-blocking):

- `SPOKEN_GRAMMAR_NOTATION`
- `EXCESSIVE_SEGMENT_LENGTH`
- `DURATION_WARNING`

Experimental development diagnostics (non-blocking, non-authoritative):

- `LOW_VOCABULARY_REUSE`
- `TOO_MUCH_NEW_CONTENT_IN_REPEAT_AFTER`
- `TOO_MUCH_NEW_CONTENT_IN_NATURAL_SPEED`
- `WEAK_SECTION_PROGRESSION`

These lexical-overlap heuristics are kept for developer diagnostics only under `validationMeta.experimentalDiagnostics` and are not used as Milestone 2 acceptance failures.

Automatic repair remains limited to objective structural failures and severe duration failures.
Topic relevance mismatch does not auto-reject or auto-repair in Milestone 2.

## Duration calculation and repair behavior

Server-calculated estimate only:

- estimated duration computed from text length, `repeatCount`, `pauseAfterMs`, `synthesisSpeed`
- model-provided duration ignored

Deterministic duration bands:

- `270..330`: valid
- `180..269` or `331..450`: warning-only deviation (`DURATION_WARNING`)
- `<180` or `>450`: severe duration error

Repair behavior:

- maximum one repair attempt
- automatic repair is limited to objective structural failures and severe duration problems
- failed repair returns retryable user error

## Frontend behavior implemented

- Milestone 2 mode submits topic to `POST /api/generate-lesson`
- shows truthful generic generation/checking state
- preserves topic on failure
- renders generated sections/segments
- derives section labels from frontend fixed mapping (`section.type` -> label)
- does not use model labels
- hides audio controls for generated lessons
- shows: "Audio generation will be added in Milestone 3."
- does not attach M1 sample MP3 to generated lessons
- keeps explicit Milestone 1 static regression mode selector

## Files added and changed

Added:

- `package.json`
- `package-lock.json`
- `.env.example`
- `server/index.js`
- `server/generation/*` modules (adapter, service, validators, prompts, estimator, constants, mapper)
- `server/generation/schema/lesson.schema.json`
- `server/fixtures/*` Milestone 2 fixtures
- `tests/generation/*.test.js`
- `learning-app/scripts/lesson-view-model.js`
- `docs/MILESTONE_2_RESULT.md`
- `docs/MILESTONE_2_TEST_CHECKLIST.md`

Updated:

- `learning-app/index.html`
- `learning-app/scripts/app.js`
- `README.md`

## Tests run and results

Automated:

- `npm run test:m1` => pass (13/13)
- `npm run test:m2` => pass (61/61)

Local smoke checks (mock mode):

- `npm run dev` started server on port 3000
- `GET /api/health` => `ok`
- `POST /api/generate-lesson` (normal topic) => `ok`
- `POST /api/generate-lesson` (repair scenario) => `ok`, `repairApplied=true`
- `npm run start` smoke-tested on port 3001 with health check `ok`

Real-provider verification:

- Azure real-provider generation was executed successfully in manual verification runs.
- Six generated lessons were manually reviewed for structural validity and language quality.
- No credentials, endpoint identifiers, or raw full provider outputs are documented here.

## Manual tests performed

Reviewed real-provider topics and outcomes:

- `～たり～たりする`: pass
- `talking about things I did last weekend`: pass
- `как рассказать о планах на выходные`: pass
- `旅行について話す`: pass with a minor level/naturalness concern
- `ordering food at a Japanese restaurant`: pass structurally, minor naturalness issues
- `～たことがある`: structurally coherent but requires human review because experiential grammar was sometimes used with overly specific past occasions

Overall conclusion from manual review:

- 5 of 6 lessons passed.
- 1 lesson needs language-quality revision.
- Pedagogical structure is acceptable for Milestone 2.
- Grammar-specific naturalness cannot be guaranteed automatically.
- Human review remains part of acceptance.

Duration observations from six real lessons:

- All six estimated durations were below the formal `270..330` target band.
- Milestone 2 duration is heuristic only (text-based estimate).
- Actual duration will be measured using Azure Speech in Milestone 3.
- `DURATION_WARNING` remains provisional in Milestone 2.
- Slight or moderate duration deviation does not block Milestone 2 acceptance.

## Known limitations

- Mock mode uses deterministic fixtures; topic relevance remains prompt-driven and user-reviewed.
- Pedagogical coherence and language naturalness still depend on model output quality.
- Experimental lexical-overlap diagnostics can produce false positives and are not authoritative quality judgments.
- Real provider integration includes explicit `azure_openai` and optional `openai_compatible`; manual quality checks were run, but pedagogical coherence still varies by model output.
- No persistence or lesson history in Milestone 2 by design.
- No generated audio/synchronization for generated lessons by design.

## Deviations from plan

- No functional scope deviations.
- Implementation detail choice: frontend mode selector allows explicit switching between Milestone 2 generation and Milestone 1 static regression in one UI.

## Milestone 2 sign-off

Milestone 2 sign-off:
- structured generation: pass
- Azure real-provider connection: pass
- objective validation: pass
- repair flow: pass
- frontend transcript rendering: pass
- pedagogical structure: pass with known language-quality limitations
- generated audio: intentionally deferred to Milestone 3
