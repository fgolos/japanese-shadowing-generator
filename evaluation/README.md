# Episode Quality Evaluation (Phase 6A)

Isolated, opt-in infrastructure for measuring the real-world quality of generated
episodes. It runs a curated corpus through the **production**
`POST /api/generate-episode` pipeline, preserves every artifact, and produces
deterministic, AI-judge, and human-review reports plus a localhost review
dashboard.

This harness is **evaluation-only**:

- It does **not** change any production generation behavior. Production modules
  (`server/index.js`, the planner, orchestrator, generators, audio, and stores)
  are imported and exercised, never modified.
- It **never makes paid external calls** unless you explicitly opt in. The safe
  defaults are fully offline (mock planner, mock generation, mock speech, no AI
  judge).
- Run outputs and private images are git-ignored and stay on your machine.

## What it measures (and the limits)

Three independent layers of evidence — never collapsed into a single score:

1. **Deterministic checks** (always run, free, offline). These are
   **structural**: they establish that an episode was generated, is well-formed
   and plays. They do not establish that the Japanese is natural or that the
   practice is useful; a `pass` means "worth listening to", not "good". The
   report and the dashboard label them "structural checks" for that reason.
   They cover generation success, canonical formats/episode types, grounding
   mode, planner confidence range, non-empty sections/script, non-zero audio,
   monotonic and well-ordered playback sync (`endMs >= speechEndMs >= startMs`),
   library playback, required/forbidden strings, speaking windows, duration
   ratio, and a
   **response privacy** check (no plans, normalized requests, prompts, or image
   data URLs leak into the public response). Every execution receives a result
   with one of these statuses:
   - **pass** — all hard checks passed and no warnings fired.
   - **warning** — all hard checks passed but one or more soft-quality checks
     (low planner confidence, small script, low Japanese-character count, low
     unique-line ratio) fired.
   - **fail** — at least one hard rule was violated.
   - **generation failed** — generation itself did not succeed (HTTP/request,
     planner, adaptation, generation, or artifact failure). The hard
     `generation_succeeded` check fails, the episode/audio/sync/library checks
     are recorded as `skip` (not a wall of redundant failures), and the
     preserved error codes plus orchestration stage are carried into the report
     and dashboard. A failed generation is **always** a deterministic `fail`,
     never `missing`.
   - **evaluation data missing** — reserved *only* for genuinely incomplete or
     corrupted run storage (e.g. no `response.json` was ever written). It is
     never produced for a generation that ran and failed.

   These are objective signals: a deterministic `fail` flags something to look
   at, but does **not** by itself mean you must reject the episode.

   The same layer reports **speaking windows**: how many pauses ask the learner
   to speak, counted by what they are asked to do there.

   | Window | Meaning |
   | --- | --- |
   | say Japanese before the answer | A cue, a pause, then the Japanese model answer. The learner has to produce the Japanese unaided. |
   | say the meaning | Japanese, a pause, then narration. The learner says what it meant. |
   | repeat / shadow | The learner says Japanese they have just heard. |

   The counts are read from the episode's steps (`interaction`,
   `expectsLearnerResponse`, `pauseAfterMs`, and the role of the next step),
   never from the practice format or the text. They appear in `report.html`,
   the dashboard, `summary.csv` and each `deterministic-evaluation.json`. A
   count is a fact about structure. Whether the pauses are well placed, long
   enough, or useful is still a listening judgement. A repeat-and-shadow format
   legitimately has no "say Japanese before the answer" windows, so a zero is
   reported, not penalised, unless a case sets `minJapaneseProductionWindows`.

2. **AI judge** (opt-in, paid). A rigorous Japanese-pedagogy reviewer scores
   eight dimensions (1–5) and lists concrete critical issues. The judge prompt
   deliberately **excludes** planner confidence, model identity, the planner's
   selection reason, prior human ratings, and the deterministic conclusion to
   reduce anchoring. Limits to keep in mind:
   - The judge is an **LLM**: treat its scores as triage, not ground truth.
   - **Self-judging is not independent.** If the judge deployment equals the
     generation deployment, a model is grading its own output. The harness
     reports whether the judge deployment is independent; prefer a different
     deployment when possible.
   - The judge does **not** score audio/pronunciation.

3. **Human review** (free, offline dashboard). The final authority. Listen to
   the audio, read the transcript, score each dimension (1–5), and record a
   verdict. The dashboard adds an `audioAndShadowingExperience` dimension the AI
   judge cannot assess.

   **Score anchors (every dimension):** 1 = unusable · 2 = weak ·
   3 = acceptable · 4 = good · 5 = excellent.

   **Verdicts:**
   - `accept` — good enough to use as-is.
   - `needs_work` — usable idea but requires fixes.
   - `reject` — not usable.

   Generation failures are shown for diagnosis but are **not human-reviewable**
   and are excluded from review completion. A deterministic failure does **not**
   automatically force a `reject` — your judgement is the source of truth.

A candidate run is **never** declared better than a baseline solely from the AI
judge — deterministic, AI, and human evidence are reported separately.

## Corpus

Corpora are validated by `corpus/phase6-baseline.schema.json` and the corpus
loader. The schema checks a corpus's shape. The ids a corpus may name are owned
by production code and are checked against it, not against a list copied into
the evaluator:

- `practiceFormat` is `auto` or any format enabled in
  `server/generation/episodePracticeFormatRegistry.js`. A format enabled in the
  app can be evaluated without touching the evaluator.
- `expectations.allowedSelectedPracticeFormats` names enabled formats (never
  `auto`), and `expectations.allowedGroundingModes` names the grounding modes of
  `server/generation/episodePlanContract.js`.
- The episode type expected for a selected format comes from
  `FORMAT_TO_CANONICAL_EPISODE_TYPE` in
  `server/generation/plannedGenerationInputContract.js`.

Per-case expectations:

| Expectation | Effect |
| --- | --- |
| `requiredStrings`, `forbiddenStrings` | Hard checks on the generated content. **Skipped when generation is mock**: mock generation returns canned content that ignores the request, so a mock run cannot satisfy or violate them. |
| `minJapaneseProductionWindows` | Hard check that the episode has at least this many "say Japanese before the answer" windows. Structural, so it applies to mock runs too. |
| `allowedSelectedPracticeFormats`, `allowedGroundingModes`, `durationRatio` | Warnings when the result falls outside them. |

Two corpora are tracked:

- `corpus/phase6-baseline.json`: the baseline described below: 24 cases in the file, **16
  enabled**. It has no `guided_grammar_lesson` case.
- `corpus/minna-lesson25-pilot.json`: four cases for one textbook lesson, two of
  them guided grammar lessons. See
  [docs/MINNA_LESSON25_PILOT.md](../docs/MINNA_LESSON25_PILOT.md) for how to run
  and review it. Pass it with `--corpus`.

### Baseline corpus

`corpus/phase6-baseline.json`
contains 24 curated cases, of which **16 are enabled** and evaluated by default. Image-based
episode generation is part of every standard baseline run. By input mode the enabled
cases break down as:

- **14 text-only** cases spanning `auto`, `dialogue_practice` and
  `progressive_sentence_drill`, multiple input languages (Japanese / English / Russian),
  and all three durations (180 / 300 / 420s); and
- **2 image-only** `auto` interpretation cases.

**Retired formats (issue #36).** `transformation_drill` and `vocabulary_drill` are no longer
offered by the application, which refuses an explicit request for them. The eight baseline
cases that request them (four each) are therefore **disabled, each with a `disabledReason`**,
and stay in the file as historical records: `eval:dry-run` lists them as disabled. A normal run
evaluates only Auto and the accepted formats. Totals changed from 24 enabled (18 text-only,
5 image-only, 1 text-plus-image, 6 images) to 16 enabled (14 text-only, 2 image-only,
0 text-plus-image, 2 images). The corpus loader refuses an *enabled* case for a retired format,
and `tests/retired-formats.test.js` shows that an evaluation built around one is refused
(`EPISODE_INPUT_PRACTICE_FORMAT_DISABLED`), never evaluated as another format. No quality
threshold or expectation was changed. Past run results are not touched.

Both image-bearing cases use the committed synthetic fixtures under
`fixtures/images/` (see [Synthetic image fixtures](#synthetic-image-fixtures)),
so a stock clone exercises image coverage with **no private assets and no extra
setup**.

### Transformation Drill cases (historical)

`transformation_drill` is retired (see above), so its four baseline cases are disabled. They
still point at their synthetic worksheet fixtures, and the old rule (an explicit transformation
case needs at least one image) remains in the loader, but an enabled retired-format case is now
a corpus error before that rule matters.

### Synthetic image fixtures

The baseline's image cases consume the committed fixtures under
`evaluation/fixtures/`:

- `fixtures/source/*.svg` — editable worksheet sources.
- `fixtures/images/*.png` — the canonical rasterized input (1200×1600 px, text
  baked into pixels, so no font is needed at evaluation time).
- `fixtures/render.ps1` — a Windows reproducibility helper that regenerates the
  PNGs from the SVGs. It is **not** a runtime dependency.

**Provenance:** every fixture was authored specifically for this repository. All
content and layout are synthetic; there is no third-party textbook content or
artwork. The fixtures exist only to test the system's image understanding and
source grounding. See `fixtures/README.md` for details.

### Private images (optional, personal experiments only)

The git-ignored `evaluation/private-assets/` directory remains available **only
for a maintainer's optional personal experiments** (for example, trying real
worksheet screenshots locally). It is **not** part of the standard baseline, and
no private asset is required to run the standard baseline. Enabled cases that
reference a missing image are reported as a corpus error.

#### Working with a private corpus copy

`recheck`/`rejudge` re-evaluate what was already generated; they **cannot add
cases to an existing run**. If you change corpus membership (for example, to add
a private image case), you must perform a **new `eval:run`** to generate those
executions. Keep the tracked baseline unedited: copy it to a private corpus file
under the ignored `private-assets/` directory, enable your case there, and point
`--corpus` at the copy.

PowerShell example — enable and run a private image case from a private corpus
copy without editing the tracked baseline:

```powershell
# 1. Place the private image where the case expects it.
Copy-Item .\my-grammar-page.png .\evaluation\private-assets\grammar-explanation.png

# 2. Make a private corpus copy (kept in the git-ignored private-assets dir).
$baseline = Get-Content .\evaluation\corpus\phase6-baseline.json -Raw | ConvertFrom-Json
foreach ($case in $baseline.cases) {
  if ($case.id -eq 'my-private-image-case') { $case.enabled = $true }
}
$baseline | ConvertTo-Json -Depth 100 |
  Set-Content .\evaluation\private-assets\private-corpus.json

# 3. Validate, then run only that case against the private corpus (offline first).
node evaluation/src/cli.js dry-run --corpus evaluation/private-assets/private-corpus.json `
  --case my-private-image-case
node evaluation/src/cli.js run --run-id private-image-mock `
  --corpus evaluation/private-assets/private-corpus.json `
  --case my-private-image-case
```

(Adjust the image filename to match the `imagePaths` declared on the case. Add
paid modes such as `--judge ai --allow-paid-calls` only when you intend to make
paid calls.)

## Paid-call safety

The CLI refuses to start a paid run unless you pass `--allow-paid-calls`. A mode
is "paid" when any of these are selected:

- `--planner ai` (Azure OpenAI episode planner)
- `--generation real` (Azure OpenAI generation)
- `--speech real` (Azure Speech)
- `--judge ai` (Azure OpenAI judge)

Before any run, the CLI prints the full plan: corpus, enabled case count, the
breakdown by input mode (text-only / image-only / text-plus-image), the number
of image-bearing cases and source images to load, enabled cases by requested
practice format, total generation calls (including repetitions), total AI judge
calls, modes, concurrency, the run directory, and — for AI judging — whether the
judge shares the generation deployment. API keys, image data URLs, and full
prompts are never printed.

The AI judge provider reads its own `EVAL_JUDGE_AZURE_OPENAI_*` settings (falling
back to `AZURE_OPENAI_*`). Set `EVAL_JUDGE_AZURE_OPENAI_DEPLOYMENT` to a
different deployment to get an independent judge.

## Commands

All commands run via `node evaluation/src/cli.js <command>` (also wired as npm
scripts). Safe defaults: `planner=mock`, `generation=mock`, `speech=mock`,
`judge=off`, `concurrency=1`, `retries=0`.

| Command | Purpose |
| --- | --- |
| `dry-run` | Validate the corpus + enabled images, compute call counts, print the plan. No server, no calls. |
| `run` | Execute the pipeline and write per-execution artifacts + reports. |
| `report` | Regenerate `summary.json` / `summary.csv` / `report.html` for a run. |
| `recheck` | Recompute deterministic evaluations for a stored run **from disk** and regenerate reports. No generation, no server, no AI/speech — used to correct an already-paid run without regenerating it. AI and human reviews are preserved. |
| `rejudge` | Re-run the AI judge over the **successfully generated** episodes of a stored run, reading stored outputs only. No generation, no server, no speech. AI judging is paid, so it is guarded by `--allow-paid-calls`. Deterministic and human reviews are preserved. |
| `review` | Serve the localhost human-review dashboard (binds to `127.0.0.1` only). |
| `compare` | Compare a candidate run against a baseline run. |

Key options: `--corpus <path>`, `--run-id <id>`, `--case <id>` (repeatable),
`--tag <tag>` (repeatable), `--max-cases <n>`, `--planner mock|ai`,
`--generation mock|real`, `--speech mock|real`, `--judge off|ai`,
`--concurrency 1..3`, `--retries 0..1`, `--resume`, `--force`,
`--allow-paid-calls`, `--dry-run`. `review`, `report`, `recheck`, and `rejudge`
accept `--run latest`. `compare` requires `--baseline <id>` and
`--candidate <id>`.

Runs are **resumable**: re-run with `--resume` and the same `--run-id` to skip
already-completed executions. `Ctrl+C` stops cleanly and marks remaining work
`interrupted`. If a run directory already exists, the CLI refuses to start
unless you pass `--resume` (continue it) or `--force` (safely delete and
recreate **only** that run's directory — the deletion is always contained within
`evaluation/runs/`). `--resume` and `--force` are mutually exclusive.

To correct an already-paid run without regenerating anything — for example after
this evaluation hardening — recompute its deterministic results from the stored
files:

```powershell
npm run eval:recheck -- --run latest
```

`recheck` reads each execution's stored `response.json`, `script.txt`,
`audio.mp3`, and saved library response, recomputes the deterministic
evaluation (turning any stored failed generation into a deterministic `fail`),
updates `deterministicStatus`, and regenerates the reports. It reads the run's
generation mode from `manifest.json`, so content expectations are skipped for a
mock run exactly as they were when it ran. It makes **no**
network, AI, or speech calls and never touches `ai-review.json` or
`human-review.json`.

### Rejudging a stored run (paid)

If an AI judge result is missing or failed for some executions — or you want to
re-run the judge after fixing judge configuration — you can rejudge a stored run
**without regenerating** it:

```powershell
npm run eval:rejudge -- --run latest --allow-paid-calls
```

`rejudge`:

- makes **no** generation calls, starts **no** production generation server, and
  makes **no** speech calls;
- reads each execution's stored `request-summary.json`, `response.json`,
  `script.txt`, `deterministic-evaluation.json`, and copied source images
  (image data URLs are reconstructed from the copied `source-images/` bytes plus
  the stored `mimeType` metadata);
- judges only **successfully generated** episodes;
- because invoking `rejudge` is an explicit request for AI reviews, by default it
  processes executions whose AI status is `missing`, `failed`, or `off`
  (executions generated with the judge off **will receive new AI reviews**); pass
  `--force` to also re-run executions that already have a successful review;
- writes `ai-review.json` atomically and, when a previously failed judge
  succeeds, moves the execution state from `judge_failed` to `evaluated`;
- preserves `deterministic-evaluation.json` and `human-review.json`;
- regenerates `summary.json`, `summary.csv`, and `report.html`;
- uses the normal paid-call guard and prints the number of intended judge calls
  before starting (AI judging is paid).

## Recommended first run (PowerShell)

```powershell
# 1. Validate the corpus and see exactly what a run would do (no calls).
npm run eval:dry-run

# 2. Fully offline baseline: real production pipeline in mock modes, no network.
node evaluation/src/cli.js run --run-id baseline-mock

# 3. Review the results in the browser (loopback only).
node evaluation/src/cli.js review --run latest

# 4. Real-speech subset: 5 short cases (one per format) with real audio.
#    This is PAID and must be authorized explicitly.
node evaluation/src/cli.js run --run-id audio-subset-real `
  --tag audio-subset --speech real --allow-paid-calls

# 5. Full real run with AI judging (PAID). Prefer an independent judge deployment.
node evaluation/src/cli.js run --run-id full-real `
  --planner ai --generation real --speech real --judge ai --allow-paid-calls

# 6. Compare a candidate run against a baseline.
node evaluation/src/cli.js compare --baseline baseline-mock --candidate full-real
```

### Standard image-bearing baseline (PowerShell)

The standard baseline includes image coverage with no custom corpus and no
private assets. A dry-run reports `enabled cases: 24`, `text-only: 18`,
`image-only: 5`, `text-plus-image: 1`, and `image-bearing cases: 6`:

```powershell
# 1. See the standard coverage (offline, no calls).
npm run eval:dry-run

# 2. Generate + judge the full baseline (PAID; real generation, mock speech).
node evaluation/src/cli.js run `
  --planner ai --generation real --speech mock --judge ai --allow-paid-calls `
  --run-id phase6-baseline-with-images

# 3. Review the results, including the source fixture thumbnails.
npm run eval:review -- --run phase6-baseline-with-images
```

## Outputs

Each run lives under `evaluation/runs/<run-id>/` (git-ignored):

- `manifest.json` — run metadata: git SHA, corpus file + SHA-256, modes, judge
  independence, case counts, status.
- `summary.json` / `summary.csv` / `report.html` — aggregate report with audio
  players, image thumbnails, and links to per-execution artifacts.
- `human-review.json` — saved dashboard reviews.
- `executions/<case-id>__rNN/` — per execution: `status.json`,
  `request-summary.json` (no image data URLs), `response.json`, `progress.json`,
  `script.txt`, `audio.mp3`, `source-images/`, `deterministic-evaluation.json`,
  and (when judging) `ai-review.json`.

## Tests

```powershell
npm run test:eval
```

All evaluation tests are offline and make no network calls. The AI judge and
provider tests inject a fake `fetch`; the runner tests perform a full
mock-mode end-to-end run with no external services; the pilot test runs all
four `minna-lesson25-pilot.json` cases through that same mock pipeline and
checks that the prompts in the pilot guide still match the corpus; the `recheck`
tests
assert that recomputation touches no network and preserves stored reviews; and
the image-fixture tests verify the committed synthetic PNG/SVG fixtures and the
baseline's input-mode coverage (24 enabled = 18 text-only + 5 image-only + 1
text-plus-image).
