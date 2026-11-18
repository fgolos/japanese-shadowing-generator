# Phase 4 — Real End-to-End Test (Universal AI Episode Generation)

This guide verifies the universal episode-generation pipeline end to end through
the browser and the HTTP API, including the real AI episode planner, real
finalized script generation, and (optionally) real Azure Speech.

> Never commit real credentials. Use a local, untracked `.env` for the values
> below. Placeholders in `.env.example` show the variable names only.

## What the universal pipeline connects

```
Browser universal form  ─┐
                         ├─►  POST /api/generate-episode
curl / PowerShell        ─┘        │
                                   ▼
              configurable planned-episode runtime
              (EPISODE_PLANNER_MODE = mock | ai)
                                   │
        planner ─► plan validation ─► adaptation ─► planned input
                                   │
                                   ▼
                 finalized generation service (GENERATION_MODE)
                                   │
                                   ▼
              audio (SPEECH_MODE) + artifacts + saved library
```

The legacy `POST /api/generate-lesson` endpoint is retired: it responds
`410 Gone` with `LEGACY_GENERATION_ENDPOINT_REMOVED` and performs no work. Use
`POST /api/generate-episode`.

## Runtime mode combinations

The pipeline composes three independent modes:

| Mode | Env var | Values |
| --- | --- | --- |
| Episode planner | `EPISODE_PLANNER_MODE` | `mock`, `ai` |
| Script generation | `GENERATION_MODE` | `mock`, `real` |
| Speech synthesis | `SPEECH_MODE` (+ `SPEECH_PROVIDER`) | `mock`, `real` |

`EPISODE_PLANNER_MODE` is never inferred from `GENERATION_MODE`. The
`GET /api/runtime-modes` endpoint reports all three independently.

### Combination A — fully offline (no paid calls)

```
EPISODE_PLANNER_MODE=mock
GENERATION_MODE=mock
SPEECH_MODE=mock
```

Use for smoke tests and UI work. No network or provider cost.

### Combination B — AI planner + real generation + mock speech

```
EPISODE_PLANNER_MODE=ai
GENERATION_MODE=real
SPEECH_MODE=mock
MODEL_PROVIDER=azure_openai
AZURE_OPENAI_ENDPOINT=...
AZURE_OPENAI_API_KEY=...
AZURE_OPENAI_DEPLOYMENT=...
AZURE_OPENAI_API_VERSION=2024-06-01
```

Exercises real multimodal planning and real finalized script generation while
avoiding paid speech minutes. The planner reuses the same Azure OpenAI
credentials as generation — there is no separate planner API key.

### Combination C — fully real (paid)

```
EPISODE_PLANNER_MODE=ai
GENERATION_MODE=real
SPEECH_MODE=real
SPEECH_PROVIDER=azure
MODEL_PROVIDER=azure_openai
AZURE_OPENAI_ENDPOINT=...
AZURE_OPENAI_API_KEY=...
AZURE_OPENAI_DEPLOYMENT=...
AZURE_SPEECH_KEY=...
AZURE_SPEECH_REGION=japaneast
```

## Setup

1. Copy `.env.example` to `.env` and fill in the chosen combination's values.
2. Start the server:

   ```powershell
   npm run dev
   ```

3. Open http://localhost:3000 in a browser.

## Browser test

1. Click **New** to open **Generate Episode**.
2. Confirm the runtime badge shows the active combination, for example
   `AI planner · Real generation · Mock speech`.
3. In **What would you like to practise?**, enter free-form material. Any of the
   following is valid input on its own:
   - A grammar explanation (e.g. `Practice ～といい for expressing hopes.`)
   - A vocabulary list (one term per line)
   - A conversation goal (e.g. `Ordering coffee politely at a café.`)
   - Exercise text pasted from a worksheet
4. Optionally add **one** reference image (PNG, JPEG, or WebP, ≤ 4 MiB) by
   clicking **Upload image**, dropping a file onto the drop zone, or pasting from
   the clipboard. You may submit with text only, image only, or both.
5. Choose a **Practice format**: leave **Auto** to let the AI planner choose, or
   pick one of Transformation Drill, Progressive Sentence Drill, Dialogue
   Practice, or Vocabulary Drill.
6. Choose a **Target duration** (3, 5, or 7 minutes).
7. Click **Generate Episode** and watch the inline progress milestones advance
   through planning and generation stages.
8. On success the player appears. Expand the developer review panel to confirm
   **Planner mode**, **Selected practice format**, and **Grounding mode**.
9. The episode is saved to the library; return to **Episodes** to confirm it
   appears and replays with audio.

The browser form sends up to six images, in the order shown (see the README for
the limits). The HTTP API accepts the full canonical `images[]` array, as shown
below.

## API test (curl / PowerShell)

The request body is the canonical universal request:

```json
{
  "input": { "text": "<free-form material>", "images": [] },
  "practiceFormat": "auto",
  "targetDurationSec": 300
}
```

`input.images[]` items are `{ "mimeType": "image/png", "dataUrl": "data:image/png;base64,..." }`.

### Text-only request

PowerShell:

```powershell
$body = @{
  input = @{ text = "Practice the ～といい grammar for expressing hopes."; images = @() }
  practiceFormat = "progressive_sentence_drill"
  targetDurationSec = 300
} | ConvertTo-Json -Depth 6

Invoke-RestMethod -Uri "http://localhost:3000/api/generate-episode" `
  -Method Post -ContentType "application/json" -Body $body
```

curl:

```bash
curl -sS http://localhost:3000/api/generate-episode \
  -H "Content-Type: application/json" \
  -d '{"input":{"text":"Practice the ～といい grammar for expressing hopes.","images":[]},"practiceFormat":"progressive_sentence_drill","targetDurationSec":300}'
```

### Image-only request (screenshot)

Build a data URL from a local image and send it with empty text:

```powershell
$bytes = [System.IO.File]::ReadAllBytes("C:\path\to\exercise.png")
$dataUrl = "data:image/png;base64," + [System.Convert]::ToBase64String($bytes)
$body = @{
  input = @{ text = ""; images = @(@{ mimeType = "image/png"; dataUrl = $dataUrl }) }
  practiceFormat = "auto"
  targetDurationSec = 420
} | ConvertTo-Json -Depth 6

Invoke-RestMethod -Uri "http://localhost:3000/api/generate-episode" `
  -Method Post -ContentType "application/json" -Body $body
```

### Explicit format and Auto

- Set `practiceFormat` to one of `transformation_drill`,
  `progressive_sentence_drill`, `dialogue_practice`, or `vocabulary_drill` to
  force that format.
- Set `practiceFormat` to `auto` to let the AI planner select the format. The
  selected format is returned in `validationMeta.selectedPracticeFormat`.

### Streaming progress

Append `?streamProgress=1` to stream NDJSON progress events
(`{"type":"milestone",...}`) followed by a final `{"type":"result","payload":...}`:

```bash
curl -sS -N "http://localhost:3000/api/generate-episode?streamProgress=1" \
  -H "Content-Type: application/json" \
  -d '{"input":{"text":"買い物の語彙","images":[]},"practiceFormat":"vocabulary_drill","targetDurationSec":300}'
```

### Verify runtime modes

```bash
curl -sS http://localhost:3000/api/runtime-modes
```

Confirm `plannerMode`, `generationMode`, `speechMode`, `speechProvider`, and the
`isPlannerMock` / `isGenerationMock` / `isSpeechMock` flags match your `.env`.

## Calls that incur provider cost

- **Episode planner** (`EPISODE_PLANNER_MODE=ai`): one multimodal Azure OpenAI
  call per generation request.
- **Script generation** (`GENERATION_MODE=real`): finalized generation calls per
  request (one or more passes depending on the format).
- **Speech synthesis** (`SPEECH_MODE=real`, `SPEECH_PROVIDER=azure`): Azure Speech
  TTS calls per synthesized segment.

`npm test` performs none of these — all automated tests run fully offline.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Server fails to start the universal runtime; `/api/generate-episode` returns 500 | Invalid `EPISODE_PLANNER_MODE` or missing generation service wiring | Set `EPISODE_PLANNER_MODE` to `mock` or `ai`; verify generation env |
| `runtime-modes` shows `plannerMode: "invalid"` | `EPISODE_PLANNER_MODE` is set to an unrecognized value | Use `mock` or `ai` (case/space-insensitive) |
| Planning fails with a 502/504 and `EPISODE_PLANNER_PROVIDER_TIMEOUT` | Planner provider timeout or upstream error | Check Azure OpenAI endpoint/key/deployment; raise `EPISODE_PLANNER_TIMEOUT_MS` |
| Planning fails with `AI_EPISODE_PLANNER_PLAN_INVALID` | The model's plan failed validation on every attempt (3 by default) | Read the code that follows it; for a brief, the `EPISODE_PLAN_BRIEF_...` code names the kind of mistake (see `AI_EPISODE_PLANNER.md`). Retry; raise `EPISODE_PLANNER_MAX_ATTEMPTS` if it recurs |
| 422 with an orchestration stage of `plan_validation` / `adaptation` / `planned_input_validation` / `execution` | Planner returned a malformed plan, or generation rejected the planned input | Inspect `errorCodes` and `orchestrationStage`; retry; adjust input |
| 400 non-retryable at `input_validation` | Request shape invalid (unknown fields, malformed `images[]`) | Send only `input.text`, `input.images[]`, `practiceFormat`, `targetDurationSec` |
| 413 Payload Too Large | Request body exceeds `UNIVERSAL_EPISODE_REQUEST_BODY_MAX_BYTES` | Reduce image size/count or raise the limit |
| Browser image rejected | Image is not PNG/JPEG/WebP or exceeds 4 MiB | Use a supported format under the browser limit |
| Audio missing in real mode | Speech misconfigured | Verify `SPEECH_MODE=real`, `SPEECH_PROVIDER=azure`, and Azure Speech credentials |
| No artifacts/library entry | Artifact or library store failure | Check `ARTIFACT_ROOT` is writable; review server logs for `library_save_failed` |
