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
   This explicitly authorizes Copilot to commit and push that issue's changes and open an unmerged PR without a
   separate commit approval. For a big or risky issue, Copilot posts a plan first and waits for your "OK". Required
   checks and independent review still apply; merging and deployment are not authorized.
3. **PR → review.** Give ChatGPT the **PR link** and nothing else. It reads the PR, the diff and the CI status through
   its GitHub connection and posts its review as a comment on the PR. Do not paste Copilot's summary back: the PR
   description already has it, and the pasted copy is where mistakes creep in. (If the connection ever fails, the old
   evidence bundle still works: `scripts/collect-copilot-review.ps1`, see `docs/COPILOT_REVIEW_WORKFLOW.md`.)
4. **Review → fixes.** In Copilot CLI, one line:
   `Address the review on PR #55 using address-review.`
   Then you test the Russian acceptance checklist in the PR description and say "merge" to yourself on GitHub.

Start a **new Copilot session for every issue**. Use the same session only for step 4 of that issue.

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
