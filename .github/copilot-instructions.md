# Copilot instructions: japanese-shadowing-generator

A **personal, single-user hobby app** (Node.js, Windows + PowerShell 5.1) that generates Japanese audio practice
episodes after Minna no Nihongo lessons and plays them on the desktop and, privately, on the owner's iPhone.
There are no customers and no historical data to preserve: refactor, replace or remove obsolete code when it
makes the result better, but avoid rewrites that are not needed. The success criterion is whether the app helps
the owner speak Japanese more fluently, not code coverage or architectural elegance.

## Hard rules (always, even if a prompt does not repeat them)

- Never read, print, edit or commit `.env`. Never touch `runtime/library` (the owner's real episodes).
- Tests and smoke runs use temporary folders and mock modes only. Isolate with `LIBRARY_ROOT`, `ARTIFACT_ROOT`,
  `STUDY_CONTEXT_PATH` and `PUBLICATION_ROOT` pointing at temp folders.
- No paid or provider calls (Azure speech, models) unless the prompt explicitly authorises one named call.
- No real uploads to Supabase and no deployments unless explicitly authorized. Real and shared projects remain single-owner. Never use a service-role or secret key.
- #142 fixture only: after claiming a fresh, isolated, disposable loopback Supabase, the integration test may use exactly two synthetic Auth identities (owner and unenrolled stranger) plus anonymous requests without a user token. Never enroll the stranger, link a real project or reuse the fixture. No second identity in the app or on the owner's machine.
- Design each new version as if it were the first: remove superseded routes, screens, navigation, adapters, fallbacks and tests/docs that exist only to preserve old implementations. Keep useful current behavior and data; do not delete real files, cloud records, backups or secrets without explicit approval. Keep the smallest complete solution and preserve security, privacy, integrity and spending limits.
- Conserve GitHub AI Credits without weakening safety gates: use Fusion Standard by default; escalate only for genuinely complex or high-risk work. Prefer targeted searches and concise command output, avoid repeating settled research or successful checks on an unchanged SHA, and run one independent review on the final changed block (plus security review for cloud/auth/storage changes).
- **Never merge a PR.** Open it and leave it for review. Do not commit to `master`; work on a branch and open a PR
  that says `Closes #N` (use `Part of #N` only when the issue clearly needs more than one PR or the prompt says so).
- Leave unrelated untracked files (any you did not create) alone. Stage files by name, never `git add -A`.

## Verification levels

Use the highest applicable level for the complete change, including tests and configuration. For Lightweight changes,
#155 supersedes #84's earlier full-suite requirement; the other local-first and safety gates remain.

- **Lightweight:** strictly documentation, instructions or skill text. Run relevant documentation, encoding and
  consistency checks; application tests are not required. Executable scripts, workflow YAML, dependencies and mixed
  changes are never Lightweight.
- **Standard:** ordinary functional and UI changes. Run focused regressions, all three local commands below on the
  final changed tree, one independent code review and applicable hosted CI; run real-browser smoke for UI.
- **Critical:** Auth, cloud, RLS, Storage, backup/restore, data integrity and safety-critical CI. Apply Standard and
  retain all applicable security review, real integration, isolation and owner UAT gates. Never weaken a gate without
  explicit approval.

Standard and Critical local commands:

```
npm run check:mojibake
npm test            # Learning App suite, then generation suite
npm run test:eval
```

CI runs the same on **Ubuntu** (Node 22), so tests must not depend on Windows paths, symlink privileges or file locks.
It runs once per PR and on `master` (a push to a PR branch is covered by the `pull_request` run, so a branch without a PR gets
no CI), as three parallel `test` legs: `learning-app` (mojibake, `test:m1`, `test:eval`) and `generation 1/2`, `generation 2/2`
(`test:m2`, split with `scripts/run-tests.js --shard`). On a PR the three slowest jsdom UI suites (`HEAVY_TESTS` in
`scripts/run-tests.js`) are skipped and run only on `master`, so run the full `npm test` locally before a PR. Docs-only changes
(Markdown-only) skip `ci.yml`; `docs-check.yml` still runs the mojibake guard on them. Non-Markdown files under
`docs/` do not skip CI.

## Workflow

- Read the [local-first policy in #84](https://github.com/fgolos/japanese-shadowing-generator/issues/84), the issue, approved plan and all current reviews. Finish the agreed acceptance criteria in one PR, not one push per comment.
- Before one authorized, consolidated push: apply the appropriate verification level. Use synthetic temp roots, mock AI/TTS and real FFmpeg for playback. Review cloud/auth/storage changes with `security-reviewer` as well. Local commits, pushes, UAT, real data access and deployments are separate decisions; a local-only request forbids remote writes.
- Diagnose failures from logs and reproduce locally first. An unavailable environment or quota is **BLOCKED**, not PASS. After infrastructure recovers, rerun only failed jobs once on the unchanged current SHA. Never push an empty commit to trigger CI or change billing. Require applicable CI, security checks and consolidated owner UAT on the final reviewed SHA before merge.
- Big or risky issues (security, auth, session lifetime, storage, architecture, material safety-gate changes): **post a short plan and wait for
  approval before writing code.** Small, well-specified issues: just implement.
- For "implement issue #N" use the `issue-to-pr` skill; for "address the review on PR #N" use `address-review`.
- Standard/Critical: finish with an independent review pass (the `code-review` agent; for `server/cloudLibrary/**` also
  `security-reviewer`) and fix real findings before opening the PR.
- UI changes: run a real-browser smoke test with `node scripts/smoke-harness.js` (synthetic owner/consent service,
  temporary library and locally generated FFmpeg audio; no provider or cloud calls)
  and report what you saw. Only leave to the owner what truly needs the real iPhone, real Azure or real Supabase.
- One session per issue. Put lasting knowledge into docs and this file rather than relying on chat history.
- The owner drives work from ChatGPT-written GitHub issues; see `docs/AI_WORKFLOW.md`. Read the issue and PR comments with `gh` instead of relying on pasted text.

## Windows / PowerShell 5.1 gotchas

- No `&&`, `||`, `?.`, `??`. Chain with `;` and check `$?` or `$LASTEXITCODE`.
- `-Encoding utf8` writes a BOM and `utf8NoBOM` is invalid in 5.1. Create and edit files with the editor tools,
  not shell redirection. Commit messages and PR bodies go in a file (`git commit -F`, `gh pr create --body-file`).
- Russian text must stay valid UTF-8 (`npm run check:mojibake` guards this). UI copy is Russian-first.

## Repository gotchas

- `APP_MODE` (`server/config/runtimeMode.js`) refuses to start if `.env` still contradicts it. `.env` is read at
  start, so removing an environment variable in PowerShell is not enough.
- A few `learning-app/tests/app.*.test.js` regex-match `learning-app/scripts/app.js` source (for example saved-input
  reuse and startup routing in `app.navigation.flow.test.js`). Editing that code means updating its regex; prefer a
  jsdom behaviour test for new coverage.
- jsdom UI tests listen on port 0; the OS can pick a fetch-blocked port ("URL uses a disallowed port"). Rerun.
- On Windows a few tests flake on file locks (`evaluation/tests/rejudge.test.js`, `study-context-store.test.js`,
  temp-folder removal). Reproduce the failing test locally before retrying the suite; report any flake.
- When tests add objects straight to `mockSupabase.objects`, also set `objectMeta` `createdAt`.
- Static test forbids `setInterval` in app code: use `setTimeout` polling. Phone width (< 900 px) must hide
  desktop-only actions (`isDesktop()`).
- Planner brief rules must be data in `GENERATION_BRIEF_CONTRACTS`: the prompt renders from it.
- Minna topics live only in `server/data/minna-catalog.json`.
- `listener/js/sync.js` and `listener/js/transcript-core.js` are **copies** of `learning-app/scripts/` (the listener deploys as a folder of
  its own). After editing an original run `node scripts/sync-listener-shared.js`; a test fails when a copy drifts.
- The episode's text for the iPhone lives in `public.library_transcripts` (`supabase/migrations/20261129000200_cloud_library.sql`),
  keyed by episode and **audio revision**; Cloud Library stores the transcript in the same immutable package as its audio.
- Security boundary of the cloud features: Windows and iPhone share one Auth identity, so a read-only phone UI is
  **not** API-level isolation. Say so wherever it matters; never claim otherwise. `/api/cloud-library/*` and cloud-owned
  episode writes are guarded per request (loopback peer, Host, Origin, content type, per-run token) because the server listens
  on all interfaces.

## Where things are

`server/` backend, `learning-app/app/` learning app (plain DOM, no framework), `listener/` iPhone listener (static; merging a change
under it to `master` deploys it to Vercel through `.github/workflows/deploy-listener.yml`, so keep PRs to it reviewable),
`server/cloudLibrary/` owner account, consent, immutable cloud storage and recovery, `tests/generation/` and `learning-app/tests/`
suites, `docs/` design notes (`LEARNING_APP.md`, `CLOUD_LIBRARY_CONTRACT.md`) and current operations (`supabase/README.md`).
