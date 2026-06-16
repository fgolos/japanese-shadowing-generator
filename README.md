# Japanese Shadowing Generator

## Current status (Milestone 3 Phase 7)

The project now supports:

- Local synchronized audio player.
- Generated structured Japanese lessons.
- Mock and Azure OpenAI lesson generation.
- Mock and Azure Speech audio generation.
- MP3 artifact generation.
- TXT script artifact generation.
- Synchronized generated transcript playback.
- MP3/TXT download links in the frontend.
- Frontend playback integration for generated lessons.

Milestone 1 static regression mode is still available.

## Run locally

1. Install dependencies.

```powershell
npm install
```

2. Create local env file.

```powershell
Copy-Item .env.example .env
```

3. Run tests.

```powershell
npm test
```

4. Start the app.

```powershell
npm run dev
```

5. Open:

```text
http://localhost:3000
```

## Modes

Generation mode:

- `GENERATION_MODE=mock`: deterministic/sample lesson generation for local development and tests.
- Azure lesson generation: `GENERATION_MODE=real` with `MODEL_PROVIDER=azure_openai`.
	- Note: some older notes may call this `GENERATION_MODE=azure`; in this repo the active value is `real`.

Speech mode:

- `SPEECH_MODE=mock`: deterministic synthetic audio used for testing.
- `SPEECH_MODE=real` with `SPEECH_PROVIDER=azure`: Azure Speech TTS.
- Legacy alias still accepted: `SPEECH_MODE=azure` (treated as `SPEECH_MODE=real`).

Azure usage requirements:

- Azure generation requires Azure OpenAI / Azure AI Foundry credentials in `.env`.
- Azure speech requires Azure Speech credentials in `.env`.
- Never commit real secrets.

## Recommended smoke-test flow

1. Run `npm test`.
2. Start with mock generation + mock speech (`GENERATION_MODE=mock`, `SPEECH_MODE=mock`).
3. Generate a lesson in the browser.
4. Verify playback, transcript highlighting, click-to-seek, and MP3/TXT downloads.
5. Optionally test Azure speech (`SPEECH_MODE=real`, `SPEECH_PROVIDER=azure`).
6. Optionally test Azure lesson generation (`GENERATION_MODE=real` + Azure model settings).

## API and artifacts

- `GET /api/health`
- `POST /api/generate-lesson`
- `GET /artifacts/:requestId/lesson.mp3`
- `GET /artifacts/:requestId/lesson.txt`

Artifacts are stored in local ephemeral storage (`runtime/artifacts` by default) and cleaned up by TTL.

## Tests and docs

- Run Milestone 1 frontend tests: `npm run test:m1`
- Run generation/backend tests: `npm run test:m2`
- Run full suite: `npm test`

For milestone-level implementation details and checklists, see `docs/`.
For the final Milestone 3 wrap-up, see `docs/MILESTONE_3_RESULT.md` and `docs/MILESTONE_3_MANUAL_TEST_CHECKLIST.md`.

## UTF-8 hygiene for Japanese text

- Japanese text in this repo should always be UTF-8.
- Terminal mojibake is not, by itself, proof that files are corrupted.
- Before changing Japanese text, run `npm run check:mojibake`.
- In PowerShell, use UTF-8 console settings when inspecting Japanese text.
