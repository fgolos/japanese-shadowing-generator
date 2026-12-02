# Working with ChatGPT and Copilot

Two assistants, two jobs. Keep them apart and most copy-pasting goes away.

| | ChatGPT (product owner and reviewer) | Copilot CLI (engineer) |
| --- | --- | --- |
| Decides | what to build next, UX, whether the audio is useful, priorities | how to build it, tests, PRs |
| Writes | **GitHub issues** with acceptance criteria; review comments on PRs | code, tests, docs, PRs, CI fixes |
| Never needs | long implementation prompts | the same rules repeated each time |

The rules that used to be pasted into every prompt now live in the repo: `.github/copilot-instructions.md`,
`.github/skills/issue-to-pr`, `.github/skills/address-review` and `.github/agents/security-reviewer.agent.md`.

## The loop (four steps)

1. **Idea → issue.** Talk to ChatGPT. Ask it to write a GitHub issue (template below) and post it with you.
2. **Issue → PR.** In Copilot CLI, one line:
   `Implement #54 using issue-to-pr.`
   For a big or risky issue, Copilot presents a plan first and waits for your "OK". Respect separate commit and push permissions. Required
   checks and independent review still apply; merging and deployment are not authorized.
3. **PR → review.** Give ChatGPT the **PR link** and nothing else. It reads the PR, the diff and the CI status through
   its GitHub connection and posts its review as a comment on the PR. Do not paste Copilot's summary back: the PR
   description already has it, and the pasted copy is where mistakes creep in. (If the connection ever fails, the old
   evidence bundle still works: `scripts/collect-copilot-review.ps1`, see `docs/COPILOT_REVIEW_WORKFLOW.md`.)
4. **Review → fixes.** In Copilot CLI, one line:
   `Address the review on PR #55 using address-review.`
   Then you test the Russian acceptance checklist in the PR description and say "merge" to yourself on GitHub.

Start a **new Copilot session for every issue**. Use the same session only for step 4 of that issue.

## Keep the current app simple, and conserve AI Credits

Treat each new version as the first version: remove superseded routes, screens, navigation and compatibility code rather than carrying them forward for history's sake. Keep useful current behavior and data; never remove real files, cloud records or backups without explicit approval, and do not weaken security or spending limits.

Use Fusion Standard by default, escalating only for genuinely complex or high-risk work. Search the relevant code and diff first, keep command output concise, do not repeat settled research or successful checks on an unchanged SHA, and run one independent review on the final changed block (plus security review for cloud/auth/storage changes). These efficiency rules do not relax required tests, review, privacy or production-authorization gates.

## Local-first integration

Read [#84](https://github.com/fgolos/japanese-shadowing-generator/issues/84), the approved plan and all open review findings. Work through the entire agreed block locally. Run focused regressions, `npm run check:mojibake`, `npm test`, `npm run test:eval`, browser smoke for UI and independent code/security review as applicable. Use a disposable checkout or synthetic temp roots, mock AI/TTS and real FFmpeg; never substitute a mocked policy check for real Supabase evidence.

With permission, send one meaningful push after the block is ready. If a hosted check fails, inspect the log and reproduce locally. If it never starts due to quota, record **BLOCKED** and stop. Once infrastructure is available, check the current head: push one consolidated change if needed, otherwise rerun only failed jobs once on that unchanged SHA. Do not trigger old SHAs, buy minutes or use empty commits. Before merge the reviewer checks the final SHA, applicable CI/security gates and one consolidated owner UAT. A listener preview requires explicit opt-in and separate deployment authorization; it is not a reason to run CI for each edit.

## Use a ChatGPT Project instead of plain chats

A **Project** keeps the instructions below, so every new chat in it already knows the app and the format. Plain chats
forget them, which is why prompts used to be long. Create one Project for this app, paste the block below into its
instructions, and start one chat per issue. Keep the GitHub connection enabled for that Project.

## Paste this into the Project instructions once

```text
You are the product owner and reviewer for my hobby app "japanese-shadowing-generator" (GitHub: fgolos/japanese-shadowing-generator).
It generates Japanese audio practice episodes after my Minna no Nihongo lessons. I am the only user. The goal is that
the audio helps me speak more fluently, not code elegance.

Copilot CLI is my engineer. It already knows the repository rules (no paid calls, never touch .env or my real library,
never merge, tests and PR format). So:
- Do NOT write long implementation prompts and do NOT repeat the repo rules.
- Write a GitHub issue instead, in this format:
    Title: short, user-visible
    Why: what I observed (real audio, real UI, real error text) and why it matters for learning Japanese
    What I want: user-visible behaviour, not code
    Acceptance: 3-6 checks I can do myself
    Out of scope: what must not change
    Risks: anything security- or data-related
- Keep issues small: one user-visible slice each.
- Treat each new version as the first: retire superseded routes and compatibility code, while preserving useful current behavior and data. Do not remove real files, cloud records or backups without explicit approval, or weaken security and spending limits.
- Use Fusion Standard by default and escalate only for genuinely complex or high-risk work. Prefer targeted searches and concise output, avoid repeating settled research or successful checks on an unchanged SHA, and use one focused independent review without relaxing required safety gates.
- When I give you a PR link, review it for: does it do what the issue asked, is the Russian UI clear, is anything
  claimed that is not proven (for example "published" without a live check), does it touch security or data. Answer
  as a list of findings, most important first, each with the file or behaviour and why. Say clearly what is fine.
- Tell me the exact one-line prompt to give Copilot next, for example
  "Implement #54 using issue-to-pr." or "Address the review on PR #55 using address-review."
- Answer me in short, plain language.
```

## Issue template (copy for any new idea)

```markdown
## Why
<what I saw or heard, with the real text or screenshot>

## What I want
<what the app should do, from my point of view>

## Acceptance
- [ ] ...
- [ ] ...

## Out of scope
<what must not change>
```

## Let Copilot work on GitHub by itself (small issues)

Assign a well-specified issue to **Copilot** on github.com (Assignees → Copilot). It works in the cloud, opens a draft PR
and follows the same `.github/` instructions; CI runs on it as usual, and ChatGPT can review it like any other PR.
Good fit: small UI or copy changes, docs, single-file fixes, test additions. Keep local Copilot CLI for anything that
needs your real `.env`, a real browser session with the mock harness, real Azure or the real iPhone, and for the
security-sensitive publishing code. Start with one or two trivial issues to see how it behaves before relying on it.
Note: the cloud agent cannot run `scripts/smoke-harness.js` in a real browser the way the CLI does, so UI work still gets
a local smoke pass before you accept it.

## Things only you can check

The real iPhone, real Azure audio quality, the real Supabase project and anything involving your `.env`. Everything
else (tests, mock browser smoke test, review) Copilot should do before the PR reaches you.
