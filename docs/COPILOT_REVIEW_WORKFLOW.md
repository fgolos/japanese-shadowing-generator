# Copilot Review Workflow

`scripts/collect-copilot-review.ps1` collects a self-contained evidence bundle for an
external Copilot review. It runs the local test suites (unless skipped), captures the
current Git working-tree state and full diff, and records Copilot's final summary from
the clipboard. The output is a timestamped folder plus a matching ZIP that can be handed
to a reviewer.

## Prerequisites

- Run from the **repository root**. The script uses repo-relative paths and Git
  commands that assume the current directory is the repo root.
- **Copy Copilot's complete final summary to the clipboard first.** The script reads the
  clipboard automatically (`Get-Clipboard -Raw`); no command-line switch is needed to
  capture the summary.

## Normal usage

```
powershell -ExecutionPolicy Bypass -File .\scripts\collect-copilot-review.ps1
```

### Optional: skip tests

Use `-SkipTests` to collect only the Git state, diff, and clipboard summary without
running the test suites (useful for a quick diff-only bundle):

```
powershell -ExecutionPolicy Bypass -File .\scripts\collect-copilot-review.ps1 -SkipTests
```

## Output location and naming

- Default output folder: `copilot-review-logs\<yyyyMMdd-HHmmss>\`
- ZIP archive: `copilot-review-logs\<yyyyMMdd-HHmmss>.zip`

The output root can be overridden with `-OutputRoot`, but the default is expected for the
normal workflow.

## Artifacts captured

Each run folder contains:

| File | Contents |
| --- | --- |
| `00-summary.txt` | Run metadata, clipboard-summary result, command success/failure counts, file listing |
| `01-command-results.txt` | Machine-readable table of every command, its exit code, and duration |
| `02-repo-state.txt` | Repo identity: location, Git root, branch, HEAD, recent commits, remotes, Node/npm versions |
| `03-tests.txt` | Full test logs (`check:mojibake`, `test`, `test:eval`) and the retry decision |
| `04-diff-check.txt` | `git diff --check` output |
| `05-diff-stat.txt` | `git diff --stat` output |
| `06-diff-name-status.txt` | `git diff --name-status` output |
| `07-git-status-short.txt` | `git status --short` output |
| `08-full-diff.patch` | Full binary-safe diff (`git diff --binary --no-ext-diff`) |
| `09-changed-files.txt` | Changed tracked and untracked files |
| `10-copilot-summary.txt` | Copilot's final summary, only when the clipboard content is accepted |

## Clipboard summary validation

The clipboard content is validated before it is saved. It is accepted only when it looks
like a real Copilot implementation summary (sufficient length plus several expected
signals such as headings and words like *summary*, *verification*, *changed files*,
*tests*, *git diff*, *git status*, *commit*, *push*, *passed*, *failed*).

If the content is rejected, **no `10-copilot-summary.txt` is created** and a warning is
written to `00-summary.txt`. Copy Copilot's complete final summary and run the script
again.

## OneDrive EPERM retry policy

`npm run test:eval` is retried **exactly once**, and **only** when the first attempt fails
with a **visible OneDrive-related EPERM** error (the output contains both `EPERM` and
`OneDrive`). Any other failure is **not** retried, and a passing first attempt is never
retried. The retry decision is logged in `03-tests.txt`.

## What the script does NOT do

- It does **not** make paid provider calls.
- It does **not** run `eval:run` or `eval:rejudge`.

## Handling the evidence bundle

Evidence bundles can contain **full diffs, repository metadata, test output, and
Copilot's summary**. Treat them as potentially sensitive and do **not** publish them
carelessly.

`copilot-review-logs/` is intentionally listed in `.gitignore` so review evidence is
never committed to the repository.

## Uploading for external review

Attach the generated ZIP (`copilot-review-logs\<timestamp>.zip`) to the external review
channel (for example, upload it directly in the review conversation). The ZIP is
self-contained, so no other files need to be shared.
