# Japanese Shadowing Generator

Repository status:

- Milestone 1 static regression prototype remains available.
- Milestone 2 structured script generation is complete with a same-origin Node server.

## Milestone 2 scope implemented

- Real structured script generation flow (server-side provider adapter).
- Local mock generation mode (`GENERATION_MODE=mock`) with deterministic fixtures.
- Server-side JSON Schema + Ajv validation and layered validation checks.
- One repair attempt maximum.
- Generated transcript rendering in frontend.
- Same-origin local serving (frontend + API from one Node server).

Topic handling in Milestone 2:

- `requestedTopic` is preserved as the source-of-truth request context.
- `lesson.topic` is treated as descriptive metadata from the model.
- Topic relevance is primarily controlled via prompt constraints and user review.
- Exact semantic relevance is not deterministically validated in Milestone 2.

Pedagogical quality controls in Milestone 2:

- Prompt enforces coherent section progression and vocabulary reuse targets.
- Hard validation remains objective (schema/structure/language/ranges/duration hard errors).
- Objective quality warnings remain non-blocking (`SPOKEN_GRAMMAR_NOTATION`, `EXCESSIVE_SEGMENT_LENGTH`, `DURATION_WARNING`).
- Lexical-overlap reuse/progression signals are retained as experimental diagnostics only and are not user-facing acceptance gates.
- No grammar-specific deterministic validator is used.
- Generated script relevance and Japanese naturalness require human review.

Out of scope and not implemented:

- TTS, generated audio, audio assembly.
- Synchronization for generated lessons.
- Persistence/library/authentication/cloud deployment.

## Setup

1. Install dependencies:

```powershell
npm install
```

2. Create local env file from placeholders:

```powershell
Copy-Item .env.example .env
```

The server loads `.env` automatically at startup using `dotenv` for both `npm run dev` and `npm run start`.

3. Keep placeholder values for mock mode (default):

```text
GENERATION_MODE=mock
```

Mock mode works when `.env` is absent or when `.env` sets `GENERATION_MODE=mock`.
- Milestone 3 Phase 6 backend integration is complete for generated lesson artifacts (MP3 + TXT) and sync metadata responses.

## Run Milestone 2 (same-origin)

Open:

```text
- Frontend/player integration for generated artifacts.

Server endpoints:

- `GET /api/health`
- `POST /api/generate-lesson`

Mode summary:

- `GENERATION_MODE=mock` supports offline development with deterministic fixtures.
- `GENERATION_MODE=real` with Azure configuration enables real provider generation.
- TTS/audio generation and synchronization for generated lessons begin in Milestone 3.

## Run Milestone 1 static regression path

Use standalone static serving for M1 regression checks:

```powershell
npx serve prototype
```

This path is for Milestone 1 regression only.

The static server must support byte-range requests (`Range` / `206`) for MP3 seeking behavior in M1.

## Tests

Run Milestone 1 tests:

```powershell
npm run test:m1
```

Run Milestone 2 tests:

```powershell
npm run test:m2
```

Run all tests:

```powershell
npm test
- `GET /artifacts/:requestId/lesson.mp3`
- `GET /artifacts/:requestId/lesson.txt`
## Security notes

- No secrets in frontend code.
- `SPEECH_MODE=mock` (default) generates deterministic lesson audio artifacts without Azure credentials.
- `SPEECH_MODE=azure` enables Azure Speech REST synthesis and requires `AZURE_SPEECH_KEY`, plus either `AZURE_SPEECH_REGION` or `AZURE_SPEECH_ENDPOINT`, and `AZURE_SPEECH_VOICE`.

Generated lesson API response now includes:

- `audio` metadata with artifact URL (`/artifacts/{requestId}/lesson.mp3`), duration, size, and content type.
- `script` metadata with artifact URL (`/artifacts/{requestId}/lesson.txt`), size, and content type.
- `sync` sample-based timing map.
- `diagnostics` for generation/speech mode and duration consistency.

Artifacts are stored under runtime-local ephemeral storage (`runtime/artifacts/{requestId}` by default).
Old artifact directories are cleaned up opportunistically using `ARTIFACT_TTL_MS`.

## Real provider mode

Set in `.env`:

- `GENERATION_MODE=real`
- `MODEL_PROVIDER=azure_openai` (recommended)
- `AZURE_OPENAI_ENDPOINT`
- `AZURE_OPENAI_API_KEY`
- `AZURE_OPENAI_DEPLOYMENT`
- `AZURE_OPENAI_API_VERSION` (optional, default `2024-06-01`)
- `REQUEST_TIMEOUT_MS`

Optional fallback provider:

- `MODEL_PROVIDER=openai_compatible`
- `MODEL_BASE_URL`
- `MODEL_API_KEY`
- `MODEL_NAME`

Real mode uses server-side requests only.

## Real-provider smoke test procedure (no credentials in repo)

1. Create/update local `.env` with real provider values (never commit `.env`).
2. Start server:

```powershell
npm run dev
```

3. Verify health:

```powershell
Invoke-RestMethod -Uri "http://localhost:3000/api/health" -Method Get
```

4. Send generation request:

```powershell
Invoke-RestMethod -Uri "http://localhost:3000/api/generate-lesson" -Method Post -ContentType "application/json" -Body '{"topic":"～たり～たりする"}'
```

5. Confirm response has `status=ok` and includes `validationMeta`.

Note:

- Do not paste credentials into terminal history that will be shared.
- Do not commit `.env`.
