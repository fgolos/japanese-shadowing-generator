---
name: issue-to-pr
description: 'Implement a GitHub issue end to end in this repository: read it, branch from the latest master, implement, verify according to risk, review, commit, push and open an unmerged PR. Use for "implement issue #N" requests.'
---

# issue-to-pr

Follow `.github/copilot-instructions.md` (hard rules, commands, gotchas). Steps:

Follow the owner's commit/push permissions. A local-only request stops before any remote write. Plan approval does not authorize deployment, migration or merge.

1. **Read.** Read the local-first policy in #84, `gh issue view N --comments`, any existing reviews, then the docs the issue names and the code it touches. Investigate before
   changing anything; do not assume the issue's diagnosis is right.
2. **Plan.** For security, auth, session, storage, architecture or material safety-gate changes, state the plan and the simplifications you
   propose, then **stop for approval**. Otherwise give a short plan and continue.
3. **Branch.** `git fetch`, then `git checkout -b <short-name> origin/master`. If the working tree has someone else's
   changes or another session is active, use `git worktree add` instead of switching branches. Never commit to `master`.
4. **Implement** the smallest complete solution. Add focused regression tests for changed behavior and update relevant
   docs. Mock modes only; temp folders only.
5. **Verify.** Apply the Lightweight, Standard or Critical level in `.github/copilot-instructions.md` to the whole
   change. If a test fails, reproduce it in isolation before retrying the affected suite or calling it a flake.
   Reuse valid exact-SHA/tree evidence; do not repeat successful checks without a reason.
6. **Real-browser check** for UI changes: `node scripts/smoke-harness.js`, drive the app, hostile-request probes for
   `/api/cloud-library/*` and cloud-owned episode writes, then stop the harness and delete its temp folder.
7. **Independent review.** For Standard/Critical run the `code-review` agent on the final diff (plus
   `security-reviewer` for cloud/auth/storage changes). Fix real findings and re-review the resolved findings.
8. **Commit and PR.** Message in a file with the trailer
   `Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>`; stage files by name; push; open the PR with
   `gh pr create --body-file` containing: `Closes #N` (`Part of #N` only when the issue needs more than one PR or the
   prompt says so), what and why, design and trade-offs, test results, the smoke-test
   evidence, and a short **Russian acceptance checklist** for the owner.
9. **CI.** Send one consolidated, verified block, not a series of diagnostic pushes. Check logs and reproduce failures locally. If infrastructure was blocked, wait for the cause to clear, verify the SHA, then rerun only failed jobs once. No empty commits or blind full reruns.
10. **Report** the PR URL, test results, CI status and what only the owner can verify. Do not merge.
