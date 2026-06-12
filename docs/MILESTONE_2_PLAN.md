# Milestone 2 Plan

## 1. Milestone scope and exclusions

### Scope

Milestone 2 adds real structured Japanese shadowing-script generation from user-entered topic input.

User flow for this milestone:

1. User enters topic in English, Japanese, or Russian.
2. User clicks Generate Lesson.
3. App sends topic + fixed lesson preferences to server-side generation.
4. App shows truthful generic generation/checking state for the synchronous request.
5. Model returns structured lesson JSON.
6. Server validates the result in layered checks.
7. If valid, script is displayed in existing transcript UI.
8. If invalid, server performs one automatic repair attempt or returns retryable error.
9. No audio generation in this milestone.
10. Generated lessons do not use Milestone 1 sample audio.
11. UI clearly states audio generation arrives in Milestone 3.

### Exclusions (explicitly out of scope)

- TTS generation.
- Audio assembly.
- Synchronization timestamp generation for real audio.
- Lesson persistence/library storage.
- Authentication.
- Cloud deployment.
- Milestone 3+ behavior.

---

## 2. Recommended architecture for adding server-side generation

### Recommendation

Use one local Node server for normal Milestone 2 development.

- The same server serves prototype static files.
- The same server exposes API endpoints:
  - POST /api/generate-lesson (real or mock mode)
  - GET /api/health
- Frontend and API are same-origin in Milestone 2 development.
- No CORS requirement for the default local Milestone 2 workflow.
- Keep npx serve prototype only for Milestone 1 regression testing.

### Why

- Meets security requirement: API key never in frontend.
- Keeps local workflow simple (single origin).
- Avoids two-process/two-origin local complexity.
- Provides direct migration path to Milestone 3.

### Architecture note

- Milestone 2 generation is synchronous request/response.
- UI should not present fake fine-grained internal stages for one sync call.
- UI may show repair status only when server metadata reports repair occurred.
- No queue/worker required yet.

---

## 3. Recommended model/provider integration approach

### Recommendation

Use a provider adapter interface with two modes:

- Mock mode (default for offline development/tests): deterministic fixture output.
- Real mode: server-side LLM call using env var secret.

### Adapter contract

- generateStructuredLesson(input): Promise<RawModelOutput>
- repairStructuredLesson(input, validationErrors, rawOutput): Promise<RawModelOutput>

### Provider response handling

- Require JSON-only output in prompt.
- Strip markdown fences if present.
- Parse JSON; if malformed, attempt one repair pass.

### Key rule

- Never call provider directly from browser code.

---

## 4. Exact lesson JSON contract

### Contract decision: repetition representation

Use repeatCount metadata (not explicit duplicated segment instances).

Reason:

- Better for later TTS assembly control (single canonical phrase + deterministic repetition expansion step).
- Better for editing UX (edit one phrase once, keep repeat intent metadata).
- Better for future synchronization generation while preserving authoring simplicity.

### Future playback-instance expansion model (documented now)

- Every repeated occurrence will receive a unique instanceId.
- Each playback instance retains sourceSegmentId.
- Each playback instance retains occurrence number (1-based).
- Future timestamps and audio bindings will belong to playback instances, not authoring segments.

### JSON-compatible schema example (model-generated payload)

```json
{
  "title": "дј‘гЃїгЃ®ж—ҐгЃ«дЅ•г‚’гЃ—гЃѕгЃ™гЃ‹",
  "topic": "пЅћгЃџг‚ЉпЅћгЃџг‚ЉгЃ™г‚‹",
  "language": "ja",
  "sections": [
    {
      "id": "sec_intro",
      "type": "introduction",
      "segments": [
        {
          "id": "seg_001",
          "text": "д»Љж—ҐгЃЇдј‘гЃїгЃ®ж—ҐгЃ®йЃЋгЃ”гЃ—ж–№гЃ«гЃ¤гЃ„гЃ¦з·ґзї’гЃ—гЃѕгЃ™гЂ‚",
          "chunkType": "phrase",
          "repeatCount": 1,
          "pauseAfterMs": 450,
          "synthesisSpeed": 0.95,
          "practiceMode": "listen"
        }
      ]
    }
  ],
  "generationWarnings": [
    "Contains possibly advanced vocabulary: еѕ©зї’"
  ]
}
```

### Field definitions

Lesson:

- title: string, non-empty
- topic: string, echo normalized user topic
- language: must be "ja"
- sections: Section[]
- generationWarnings: string[] (can be empty)

Section:

- id: unique string
- type: enum:
  - introduction
  - short_practice
  - expanded_practice
  - repeat_after
  - shadowing
  - natural_speed
- segments: Segment[] with at least one segment

Segment:

- id: globally unique string within lesson
- text: non-empty Japanese spoken text
- chunkType: enum:
  - phrase
  - sentence
- repeatCount: integer 1..4
- pauseAfterMs: integer 0..4000
- synthesisSpeed: number 0.75..1.25
- practiceMode: enum:
  - listen
  - repeat_after
  - shadow
  - natural

Section-specific recommended pause ranges (guidance, not hard schema bounds):

- introduction: 300..1200
- short_practice: 500..2000
- expanded_practice: 400..1600
- repeat_after: 800..2500
- shadowing: 200..800
- natural_speed: 0..400 (0 ms explicitly allowed)

### Contract clarifications

- visibleLabel is not model-generated; UI derives localized labels from fixed section type values.
- Model-provided estimatedDurationSec is ignored if present.
- Server always computes duration independently.

### Server-returned validation metadata (not model-authored)

- validationMeta.calculatedEstimatedDurationSec: integer
- validationMeta.durationBand: valid | repairable | hard_error
- validationMeta.repairApplied: boolean
- validationMeta.errorCodes: string[]

---

## 5. Prompt design strategy

### Primary generation prompt strategy

System constraints:

- Generate only Japanese spoken segment text.
- Output strict JSON only; no prose.
- Follow exact schema and enums.
- Include all required section types in pedagogical order.
- Keep level around Genki Lesson 16.
- Repeat target grammar/vocabulary naturally.
- No spoken numbering, no English/Russian inside segments.
- Do not generate visibleLabel.
- Do not generate estimatedDurationSec.

User payload:

- topic (raw user input)
- fixed preferences:
  - target difficulty
  - target duration goal ~300 sec
  - default pause/repeat/speed policy by section type

### Repair prompt strategy (single attempt)

- Provide invalid raw output + concrete validation errors.
- Instruct model to return corrected JSON only.
- Forbid schema changes and extra fields.

### Prompt safety notes

- Include explicit refusal handling path.
- Keep diagnostics server-side only.

---

## 6. Validation rules

Validation runs in layers; fail fast at schema layer, aggregate actionable messages for later layers.

### Machine-readable schema implementation

- Use JSON Schema + Ajv as the contract implementation for this JavaScript codebase.
- Use the same JSON Schema for runtime validation and automated tests.

### Layer 1: Schema validation

- required fields exist.
- enum values valid.
- section ids unique.
- segment ids unique globally.
- repeatCount in range 1..4.
- pauseAfterMs in range 0..4000.
- synthesisSpeed in range 0.75..1.25.
- language == "ja".

### Layer 2: Structural validation

- required section types all present.
- section order must be:
  1. introduction
  2. short_practice
  3. expanded_practice
  4. repeat_after
  5. shadowing
  6. natural_speed
- every section has >= 1 segment.
- segment text non-empty after trim.
- no spoken sentence numbering patterns (e.g., "1.", "з¬¬1ж–‡").

### Layer 3: Language validation

- spoken text must be Japanese-dominant.
- reject English/Russian explanatory contamination in segment text.
- punctuation sanity (avoid excessive symbols/ASCII artifacts).

### Layer 4: Topic context handling

- Preserve original user input as `requestedTopic` for request context and UI display.
- Allow model-generated `lesson.topic` as descriptive metadata.
- Topic relevance is guided by prompting and reviewed by the user.
- Do not hard-fail generation based on deterministic topic relevance heuristics in Milestone 2.

### Layer 5: Level-suitability heuristics

- sentence length threshold warnings (e.g., very long segments).
- warn on suspected advanced grammar markers list.
- warn on high difficulty kanji/vocabulary frequency.
- include explicit caveat: strict Genki Lesson 16 compliance cannot be guaranteed automatically.

### Layer 6: Duration estimation validation

- compute estimated duration from segment text length, repeatCount, synthesisSpeed, and pauses.
- deterministic validation bands:
  - 270..330 sec: valid
  - 180..269 sec or 331..450 sec: warning-only deviation
  - below 180 sec or above 450 sec: hard validation error
- automatic repair is for objective structural failures and severe duration problems.
- if repair fails, return retryable user error.
- never claim exact spoken duration before TTS exists.

---

## 7. Duration-estimation approach

### Formula (heuristic)

For each segment:

- chars = count of Japanese characters and punctuation in text
- baseMs = chars * baseMsPerChar
  - recommended initial baseMsPerChar = 170
- speedAdjustedMs = baseMs / synthesisSpeed
- repeatedMs = speedAdjustedMs * repeatCount
- pausesMs = pauseAfterMs * repeatCount

Total estimate:

- estimatedDurationMs = sum(repeatedMs + pausesMs)
- estimatedDurationSec = round(estimatedDurationMs / 1000)

### Authority and calibration

- Server-calculated estimate is authoritative.
- Ignore model-provided estimatedDurationSec when present.
- Adjust baseMsPerChar in Milestone 3 when real TTS durations are available.

---

## 8. Repair and retry flow

### Flow

1. Receive model output.
2. Parse JSON.
3. Run layered validation.
4. If valid => return generated lesson + validation metadata.
5. If invalid with repairable errors => run one repair attempt.
6. Re-parse and re-validate repaired output.
7. If valid => return repaired lesson + validation metadata.
8. If still invalid => return retryable user error.
9. If invalid with hard errors => return retryable user error.

### Error handling requirements

- malformed JSON => repair attempt.
- model refusal/empty output => user-friendly retryable error.
- timeout => retryable error with preserved topic.
- after failed repair => retryable user error.
- separate:
  - user-facing error messages,
  - technical diagnostics logs.

### User-facing error mapping examples

- "Could not generate a valid lesson script. Your topic was preserved. Please retry."
- "The generated lesson format was invalid after one repair attempt. Please retry."

---

## 9. UI changes

### Required UI updates

- Keep existing generation form and transcript area.
- Replace Milestone 1 fake generation path with API-driven generation mode.
- For synchronous request, show truthful generic status (for example: "Generating lesson..." then "Checking lesson...").
- Do not show fake internal staged progress for a single sync request.
- Show repair status only if server reports repairApplied=true.
- Render generated section headings and segment list in existing transcript UI.
- Derive section labels in UI from section type enum values (localized mapping table), not from model payload.
- Disable/hide audio controls for generated lessons in Milestone 2.
- Show explicit banner:
  - "Audio generation will be added in Milestone 3."
- Keep topic value after failure for easy retry.

### Milestone 1 compatibility

- Preserve a switch to run old static mock lesson path for regression checks.

---

## 10. Local mock mode

### Requirements

- No external dependency required.
- Deterministic outputs for tests.

### Recommendation

- Environment flag GENERATION_MODE=mock|real
- mock mode returns fixture JSON from local file by topic class.
- fixture includes both valid and intentionally-invalid payloads for testing repair path.

---

## 11. Security and secret handling

### Requirements

- No API key in frontend.
- Secrets via environment variables.
- .env.example only placeholders.
- Never log secrets/auth headers.
- Do not log complete prompts by default.
- Do not log complete model outputs by default.

### Plan

- Add server env vars:
  - MODEL_API_KEY=
  - MODEL_BASE_URL=
  - MODEL_NAME=
  - GENERATION_MODE=mock
  - REQUEST_TIMEOUT_MS=45000
- Provide .env.example with dummy placeholders.
- Redact known secret headers/keys in logs.
- Add gitignore check for .env.
- Default structured logs include requestId and validation error codes.

---

## 12. Test strategy

### Automated tests

Add tests for:

- JSON Schema (Ajv) validation pass/fail
- duplicate segment IDs
- missing required sections
- invalid enum values
- non-Japanese contamination
- duration estimation behavior and deterministic band classification
- literal Japanese grammar/vocabulary topic validation
- arbitrary-topic acceptance for EN/JA/RU input when objective validation passes
- malformed model response parsing
- repair attempt success path
- repair attempt failure path
- user-facing error mapping
- server ignores model-provided estimatedDurationSec
- UI-derived section labels from section type values
- playback-instance expansion model documentation/contract fixtures

### Manual tests

Run generation for topics:

- Japanese: пЅћгЃџг‚ЉпЅћгЃџг‚ЉгЃ™г‚‹
- English: talking about things I did last weekend
- Russian: РєР°Рє СЂР°СЃСЃРєР°Р·Р°С‚СЊ Рѕ СЃРІРѕРёС… РїР»Р°РЅР°С… РЅР° РІС‹С…РѕРґРЅС‹Рµ

For each:

- generation completes or returns retryable error
- structured output rendered in transcript UI
- no audio generated
- Milestone 3 audio message visible

---

## 13. Acceptance criteria

Milestone 2 is accepted when:

1. Topic in EN/JA/RU can be submitted.
2. Real server-side generation endpoint is used.
3. Returned output conforms to strict contract after validation/repair.
4. Required section types exist in sensible order.
5. Segment contract fields are valid.
6. Language/topic/level/duration heuristics run and produce warnings when needed.
7. One repair attempt occurs for invalid output.
8. Failure path preserves topic and shows clear retryable message.
9. Generated content appears in transcript UI without using Milestone 1 sample audio.
10. UI clearly states audio arrives in Milestone 3.
11. Automated tests for all required validation/repair behaviors pass.
12. Milestone 1 static mode remains runnable.
13. Duration used for validation and response metadata is server-calculated.
14. Topic relevance is primarily prompt-guided and user-reviewed; deterministic semantic validation is not enforced.
15. Section labels are derived in UI from fixed section types, not model-provided labels.
16. Playback-instance expansion model is documented (instanceId, sourceSegmentId, occurrence, instance-level timing/audio ownership).
17. Local Milestone 2 development uses same-origin frontend/API serving from one Node server.

---

## 14. Files expected to be added or changed

### Add

- server/index.js (single local server: static + API)
- server/generation/providerAdapter.js
- server/generation/promptBuilder.js
- server/generation/repairPromptBuilder.js
- server/generation/schema/lesson.schema.json
- server/generation/validators/schemaValidator.js
- server/generation/validators/structureValidator.js
- server/generation/validators/languageValidator.js
- server/generation/validators/topicValidator.js
- server/generation/validators/levelValidator.js
- server/generation/durationEstimator.js
- server/generation/errorMapper.js
- server/generation/generateLessonService.js
- server/fixtures/mock-valid-*.json
- server/fixtures/mock-invalid-*.json
- tests/generation/*.test.js
- .env.example

### Change

- prototype/scripts/app.js (same-origin API generation flow + truthful generic status + repair indicator + no-audio messaging)
- prototype/index.html (generation status text and Milestone 3 audio note)
- README.md (single-server Milestone 2 run instructions and env setup; keep npx serve path for M1 regression)
- docs/MILESTONE_2_PLAN.md

---

## 15. Exact implementation sequence

1. Define and freeze lesson JSON authoring contract and enums.
2. Implement canonical JSON Schema and wire Ajv runtime validation.
3. Implement layered validators including split topic validation and deterministic duration bands.
4. Implement mock provider adapter + fixtures.
5. Implement repair flow and error mapping.
6. Implement one local Node server serving static prototype and API endpoints.
7. Add .env.example and local config loading.
8. Update frontend generation flow to call same-origin API endpoint.
9. Render generated sections/segments with UI-derived section labels.
10. Disable audio path for generated lessons and show Milestone 3 notice.
11. Add automated tests for schema, validation, parsing, repair, and logging/error behavior.
12. Run manual tests for JA/EN/RU topics.
13. Update docs with setup/test instructions and milestone outcomes.

---

## 16. Commands expected to run

From repository root (examples, no cloud provisioning):

- Install dependencies:
  - npm install
- Run Milestone 2 local same-origin server (static + API):
  - npm run dev
- Milestone 1 regression-only static hosting:
  - npx serve prototype
- Run automated tests:
  - node --test "prototype/tests/*.test.js"
  - node --test "tests/generation/*.test.js"

Note:

- Exact command names depend on scripts introduced during implementation.
- Keep npx serve prototype available for Milestone 1 regression testing only.

---

## 17. Risks and unresolved decisions

### Risks

- LLM may still produce malformed JSON despite strict prompting.
- Topic relevance quality is model-dependent and requires user review in Milestone 2.
- Language contamination detection may produce false positives.
- Level heuristics may over-warn on valid but uncommon vocabulary.
- Duration estimation can drift from eventual TTS reality.

### Mitigations

- One repair attempt with precise error-guided prompt.
- Deterministic schema validation and strict enum enforcement.
- Keep warnings separate from hard-fail errors where appropriate.
- Track validation warning frequencies to tune heuristics.

### Remaining unresolved decisions

- Final provider/model selection for best Japanese pedagogical quality.
- Exact heuristic thresholds for advanced grammar/kanji warnings.

---

## Milestone boundary reminder

This plan is intentionally limited to Milestone 2 script generation only.

Not included here:

- TTS generation
- audio assembly
- synchronization generation from audio
- lesson persistence
- authentication
- production deployment
