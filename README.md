# Japanese Shadowing Generator

## Current status (Phase 6: quality evaluation)

The generation pipeline is feature-complete; the current phase focuses on
measuring real-world episode quality. See
[evaluation/README.md](evaluation/README.md) for the isolated, opt-in evaluation
harness that runs a curated corpus through the production
`POST /api/generate-episode` pipeline and produces deterministic, AI-judge, and
human-review reports. The evaluator changes no production behavior and never
makes paid calls unless explicitly authorized.

The current checkpoint is a four-episode pilot for one textbook lesson. See
[docs/MINNA_LESSON25_PILOT.md](docs/MINNA_LESSON25_PILOT.md) for the prompts,
the offline and paid commands, and the review sheet.

**Front door.** `npm run dev`, then <http://localhost:3000/> opens the learning app (Russian
UI: Home, Practice, My lessons, player). The player listens in two ways over one audio element:
«Слушать» and «Слушать с текстом» (synchronized Japanese text with furigana, see
[docs/LEARNING_APP.md](docs/LEARNING_APP.md)). The page for creating new episodes is at
`/create`; saved episodes live in one «Мои занятия» section at `/app/#/lessons`, with list and
expanded-table views. `/library` returns 404. Generation results and lesson links open the Learning
App's unified player; the retired `/episodes/:id` route also returns 404
([docs/DESKTOP_UI.md](docs/DESKTOP_UI.md)). One setting, `APP_MODE=mock|live`, decides whether the
app is a free demo or really calls Azure. See
[docs/RUSSIAN_CREATION_UX.md](docs/RUSSIAN_CREATION_UX.md). The current keep/remove decisions and evidence for
retired surfaces are in [docs/LEGACY_SURFACE_AUDIT.md](docs/LEGACY_SURFACE_AUDIT.md).

The creation page also has a small **Study Context** card that remembers
your Minna no Nihongo lesson, lets you tick the grammar topics the textbook lists
for it (a read-only catalog of lessons 1-50), and prepares an editable request from
them. See [docs/STUDY_CONTEXT.md](docs/STUDY_CONTEXT.md) and
[docs/MINNA_CATALOG.md](docs/MINNA_CATALOG.md). **Mixed Review** turns your ticked
current-lesson and earlier topics into one Active Production episode with a checked
4/6 split: [docs/MIXED_REVIEW.md](docs/MIXED_REVIEW.md).

**Cloud listening (design only).** [docs/CLOUD_LISTENING_PLAN.md](docs/CLOUD_LISTENING_PLAN.md) is the
reviewed plan for private listening on an iPhone: architecture options, trust boundaries, explicit approval of
real-speech episodes, and checklists. Nothing is deployed. `npm run publication -- list` is an offline tool
that approves episodes and writes a local package folder; it never uploads anything.

**Private Supabase setup (stage 2b).** [supabase/README.md](supabase/README.md) is the runbook for the free-tier project behind the
private listener: reviewed SQL migrations with owner-only row-level security and a private bucket, the listener page in
`listener/`, the owner setup, and the cloud publisher. It is tested offline (including on a throw-away local PostgreSQL).
The listener page in `listener/` is the owner's private iPhone player (mobile-first, sound only): [docs/IPHONE_LISTENER.md](docs/IPHONE_LISTENER.md).

**Cloud publisher (stage 2c, manual, plan-first).** `npm run cloud-publish` sends the episodes you approved to the private catalog and bucket from the Windows PC, signing in as the one owner. It plans by default (read-only), applies only a plan you reviewed and typed back, never deletes implicitly, and re-checks every package entry against the local library and approvals. Both devices share one Auth identity, so the phone has the same API permissions; its read-only look is a UI precaution, not authorization isolation. Tested offline with synthetic episodes only; no real episode has been uploaded. Runbook: [supabase/README.md](supabase/README.md).

**Publish to iPhone from the desktop app.** In the learning app («Мои занятия») a real-speech episode has «Опубликовать на iPhone»: review, approve, read the plan, confirm, and see the verified result with the listener link, with no PowerShell. You sign in to the cloud **once per app run** («Войти в облако»; in-memory only, bounded idle and absolute lifetime, «Выйти из облака»), and «Мои занятия» shows per episode whether it is in the cloud (Опубликовано / Изменено после публикации / Не опубликовано / Не проверено, older results labelled with the time of their check). It reuses the publisher above behind loopback-only, token- and origin-checked local endpoints, keeps no password or token anywhere on disk, never deletes implicitly (the one removal is a separate «Удалить из облака» for a single episode, after a read-only plan and a typed confirmation, never touching the local recording; an interrupted removal can be finished later from «Проверить остатки в облаке» on the same card), and has the same shared-identity limit. Needs three `.env` lines. Guide: [docs/PUBLISH_TO_IPHONE.md](docs/PUBLISH_TO_IPHONE.md).

**UX preview.** An interactive, Russian-first, mobile-first prototype of the planned
"learning companion" lives at `/ux-preview/` (run `npm run dev`, then open
<http://localhost:3000/ux-preview/>). It uses clearly labelled demo data, simulated
playback and sends nothing anywhere. See
[docs/PRODUCT_UX_VISION.md](docs/PRODUCT_UX_VISION.md).

**Learning app.** `/app/` is the Russian-first listening interface on real data: Home,
Practice (find existing episodes by Minna topics), My lessons and a player with real audio,
resume and a queue. See [docs/LEARNING_APP.md](docs/LEARNING_APP.md).

**Library metadata.** New episodes remember the Minna lesson and catalog topics you
explicitly picked, and the library can answer exact/partial topic searches. Old episodes can
be cleared with an explicit, dry-run-by-default command: `npm run library:reset`. See
[docs/REAL_LIBRARY_METADATA.md](docs/REAL_LIBRARY_METADATA.md).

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

**One setting: `APP_MODE`.** `APP_MODE=mock` (default) is a free demo: offline planner,
sample generation and synthetic test audio, nothing paid. `APP_MODE=live` uses the AI
planner, AI generation and Azure speech (paid; needs the Azure keys in `.env`). The
server resolves it once at start-up and passes it to every service, so the badge on the
page and `GET /api/runtime-modes` always show what actually runs. Contradictory old
variables stop the server with an explanation, unless `ALLOW_MODE_OVERRIDES=1` is set
(developer use). Details and PowerShell steps: [docs/RUSSIAN_CREATION_UX.md](docs/RUSSIAN_CREATION_UX.md).

The three legacy variables below still work on their own, and as developer overrides.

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
- `GET /api/runtime-modes` (reports the resolved `appMode` and its Russian label, plus the planner, generation, and speech modes it implies)
- `POST /api/generate-episode` (universal AI episode generation; accepts the
  canonical `input.images[]` array and an Auto-or-explicit `practiceFormat`).
  Append `?streamProgress=1` for NDJSON progress streaming.
- `POST /api/generate-lesson` (retired; responds `410 Gone` with
  `LEGACY_GENERATION_ENDPOINT_REMOVED`. Use `/api/generate-episode`.)
- `GET /artifacts/:requestId/lesson.mp3`
- `GET /artifacts/:requestId/lesson.txt`
- `GET /api/library/lessons` (saved episodes; never includes source inputs)
- `GET /api/library/lessons/:lessonId/audio` (the MP3 as a byte stream with Range support;
  used by the learning app)
- `GET /api/library/episodes` (lean, UX-ready records with requested Minna lesson/topic
  tags and exact/partial topic matching; no audio or script is read. See
  [docs/REAL_LIBRARY_METADATA.md](docs/REAL_LIBRARY_METADATA.md))
- `GET /api/library/lessons/:lessonId` (playback; reports only
  `sourceInputsAvailable`, `previousVersionAvailable`, and a `customDisplayName`
  when the user renamed the episode)
- `GET /api/library/lessons/:lessonId/source-inputs` (the saved request an
  episode was generated from, fetched on demand; `404` with
  `LIBRARY_SOURCE_INPUTS_NOT_FOUND` for episodes saved without inputs)
- `POST /api/library/lessons/:lessonId/regenerate` (same request and pipeline as
  `/api/generate-episode`, including `?streamProgress=1`, but the result replaces
  that episode's content in place)
- `POST /api/library/lessons/:lessonId/restore-previous` (switches the episode
  back to its retained previous version; nothing is generated)
- `PATCH` / `DELETE /api/library/lessons/:lessonId`,
  `POST /api/library/lessons/:lessonId/play`

The browser creation page (`/create`, "Создать занятие") drives the universal endpoint with a single
free-form "What would you like to practise?" field plus optional reference
images: up to 6 PNG, JPEG, or WebP images, 4 MB each and 20 MB in total, sent in
the order shown. Those limits match the AI planner's defaults
(`EPISODE_PLANNER_MAX_IMAGES`, `EPISODE_PLANNER_MAX_TOTAL_IMAGE_BYTES`), which
reject a larger request outright; the form names any image it does not add
rather than dropping it. Every practice format accepts the same input: text
only, images only, or both, with any number of images up to those limits.
Transformation Drill reads all attached images, in order, as one worksheet.
Successful episodes are saved to
the library with audio and artifacts. See `docs/PHASE_4_REAL_END_TO_END_TEST.md`
for a full real end-to-end walkthrough.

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

In My lessons, **Reuse inputs** opens the create form with those inputs
restored, every image included and in order. **Generate as new** is the default:
it creates a separate episode and leaves the original unchanged. If generation
fails, the edited form stays as it was for a retry. Episodes saved before this
existed have no `source-inputs` folder: they still play, and Reuse inputs
explains that nothing was saved. A saved request that exceeds the form's image
limits (possible only through the HTTP API) loads the leading images that fit
and states which ones are not included.

### Regenerating an episode in place

From a form opened with Reuse inputs, **Regenerate this episode** (after a
confirmation) replaces that episode's generated content and saved inputs. The
episode keeps its ID and URL, a name the user gave it, its favorite status, its
creation date, and its play count, and no library entry is added.

The complete new package is staged in its own folder first. The episode then
switches to it by rewriting one small pointer file, so a reader gets the old
version or the new one, never a mix. A generation or save failure leaves the
existing version playable and the edited form in place.

```text
runtime/library/<lessonId>/metadata.json, audio.mp3, ...   the version as first saved
runtime/library/<lessonId>/package-versions.json           { activeVersionId, previousVersionId }
runtime/library/<lessonId>/versions/<versionId>/...        one complete package per later version
```

Exactly one earlier version is kept. **Restore previous version** on the episode
page switches back to it, content and saved inputs together, without any planner,
model, or speech call. The version being left becomes the retained one, so
restoring again switches back. Regenerating again permanently removes the older
retained version, and deleting the episode removes every version. An episode
that was never regenerated has no pointer file or `versions` folder.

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
