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

1. **Deterministic checks** (always run, free, offline). Structural and contract
   guarantees: canonical formats/episode types, grounding mode, planner
   confidence range, non-empty sections/script, non-zero audio, monotonic and
   well-ordered playback sync (`endMs >= speechEndMs >= startMs`), library
   playback, required/forbidden strings, duration ratio, and a **response
   privacy** check (no plans, normalized requests, prompts, or image data URLs
   leak into the public response). These are objective pass/warning/fail signals.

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

3. **Human review** (free, offline dashboard). The final authority. The
   dashboard adds an `audioAndShadowingExperience` dimension the AI judge cannot
   assess, plus a verdict (`accept` / `needs_work` / `reject`) and notes.

A candidate run is **never** declared better than a baseline solely from the AI
judge — deterministic, AI, and human evidence are reported separately.

## Corpus

`corpus/phase6-baseline.json` (validated by `corpus/phase6-baseline.schema.json`)
contains 24 curated cases: 21 enabled text cases spanning all five practice
formats (`auto`, `dialogue_practice`, `progressive_sentence_drill`,
`vocabulary_drill`, `transformation_drill`), multiple input languages
(Japanese / English / Russian), and all three durations (180 / 300 / 420s).
Three image cases are present but **disabled by default** because they reference
private assets.

### Private images

Image-based cases reference files under `private-assets/`, which is git-ignored
(only `.gitkeep` is tracked). To exercise them, drop the referenced files into
`private-assets/` and set the case `"enabled": true`. Enabled cases that
reference a missing image are reported as a corpus error; disabled image cases
are skipped without error.

## Paid-call safety

The CLI refuses to start a paid run unless you pass `--allow-paid-calls`. A mode
is "paid" when any of these are selected:

- `--planner ai` (Azure OpenAI episode planner)
- `--generation real` (Azure OpenAI generation)
- `--speech real` (Azure Speech)
- `--judge ai` (Azure OpenAI judge)

Before any run, the CLI prints the full plan: corpus, enabled case count, total
generation calls (including repetitions), total AI judge calls, modes,
concurrency, the run directory, and — for AI judging — whether the judge shares
the generation deployment. API keys, image data URLs, and full prompts are never
printed.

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
| `review` | Serve the localhost human-review dashboard (binds to `127.0.0.1` only). |
| `compare` | Compare a candidate run against a baseline run. |

Key options: `--corpus <path>`, `--run-id <id>`, `--case <id>` (repeatable),
`--tag <tag>` (repeatable), `--max-cases <n>`, `--planner mock|ai`,
`--generation mock|real`, `--speech mock|real`, `--judge off|ai`,
`--concurrency 1..3`, `--retries 0..1`, `--resume`, `--allow-paid-calls`,
`--dry-run`. `review` and `report` accept `--run latest`. `compare` requires
`--baseline <id>` and `--candidate <id>`.

Runs are **resumable**: re-run with `--resume` and the same `--run-id` to skip
already-completed executions. `Ctrl+C` stops cleanly and marks remaining work
`interrupted`.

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
mock-mode end-to-end run with no external services.
