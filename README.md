# Japanese Shadowing Generator

## Current status (Phase 6: quality evaluation)

The generation pipeline is feature-complete; the current phase focuses on
measuring real-world episode quality. See
[evaluation/README.md](evaluation/README.md) for the isolated, opt-in evaluation
harness that runs a curated corpus through the production
`POST /api/generate-episode` pipeline and produces deterministic, AI-judge, and
human-review reports. The evaluator changes no production behavior and never
makes paid calls unless explicitly authorized.

The project supports:

- Local synchronized audio player.
- Generated structured Japanese lessons.
- Mock and Azure OpenAI lesson generation.
- Mock and Azure Speech audio generation.
- MP3 artifact generation.
- TXT script artifact generation.
- Synchronized generated transcript playback.
- MP3/TXT download links in the frontend.
- Frontend playback integration for generated lessons.
- Automated episode quality evaluation (see `evaluation/`).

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

Episode planner mode (universal `POST /api/generate-episode` pipeline):

- `EPISODE_PLANNER_MODE=mock`: deterministic offline planner (default; no network).
- `EPISODE_PLANNER_MODE=ai`: real multimodal AI episode planner that selects the
  practice format and grounds generation on the universal input.
- This mode is independent of `GENERATION_MODE` and `SPEECH_MODE` and is never
  inferred from them. `GET /api/runtime-modes` reports all three independently.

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
- `GET /api/runtime-modes` (reports planner, generation, and speech modes)
- `POST /api/generate-episode` (universal AI episode generation; accepts the
  canonical `input.images[]` array and an Auto-or-explicit `practiceFormat`).
  Append `?streamProgress=1` for NDJSON progress streaming.
- `POST /api/generate-lesson` (retired; responds `410 Gone` with
  `LEGACY_GENERATION_ENDPOINT_REMOVED`. Use `/api/generate-episode`.)
- `GET /artifacts/:requestId/lesson.mp3`
- `GET /artifacts/:requestId/lesson.txt`
- `GET /api/library/lessons` (saved episodes; never includes source inputs)
- `GET /api/library/lessons/:lessonId` (playback; reports only
  `sourceInputsAvailable`)
- `GET /api/library/lessons/:lessonId/source-inputs` (the saved request an
  episode was generated from, fetched on demand; `404` with
  `LIBRARY_SOURCE_INPUTS_NOT_FOUND` for episodes saved without inputs)
- `PATCH` / `DELETE /api/library/lessons/:lessonId`,
  `POST /api/library/lessons/:lessonId/play`

The browser **Generate Episode** view drives the universal endpoint with a single
free-form "What would you like to practise?" field plus an optional single
reference image. The HTTP API accepts multiple images; the browser is limited to
one. Successful episodes are saved to the library with audio and artifacts. See
`docs/PHASE_4_REAL_END_TO_END_TEST.md` for a full real end-to-end walkthrough.

### Saved episode inputs

Each episode saved through `/api/generate-episode` keeps the validated request it
was generated from: the text, the original images in order, the requested
practice format (a request for Auto is saved as `auto`, not as the format Auto
chose), and the practice length. They are stored as an optional, versioned part
of the episode package and are removed when the episode is deleted:

```text
runtime/library/<lessonId>/source-inputs/manifest.json   (schemaVersion 1)
runtime/library/<lessonId>/source-inputs/image-001.png   (one file per image)
```

On an episode page, **Reuse inputs** opens the create form with those inputs
restored. **Generate as new** creates a separate episode and leaves the original
unchanged; if generation fails, the edited form stays as it was for a retry.
Episodes saved before this existed have no `source-inputs` folder: they still
play, and Reuse inputs explains that nothing was saved. The form still edits one
image, so reusing a request saved with more images loads the first and states
which images are not included. In-place regeneration is not implemented yet
(see BL-05 in `docs/PRODUCT_BACKLOG.md`).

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
