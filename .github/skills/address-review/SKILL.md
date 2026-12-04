---
name: address-review
description: Fix the review findings on an existing pull request of this repository, on its own branch, with regression tests, then push to the same PR. Use for "address the review on PR #N".
---

# address-review

1. **Read the review**, not a pasted copy: `gh pr view N --comments --json comments,reviews` and
   `gh api repos/{owner}/{repo}/pulls/N/comments`. Work on the PR's existing branch (`gh pr checkout N`, or a worktree if
   the current checkout has other work). Do not open another PR.
2. **Check each finding against the code.** Say whether it is confirmed, partly true or wrong. Do not weaken a
   validation or a security rule merely to make a finding go away.
3. **Finish the agreed scope.** Read #84, the linked issue, approved plan and all reviews. Check every remaining acceptance criterion in this PR, not just the last comment. Do not add unrelated features.
4. **Regression coverage** for every confirmed finding, appropriate to its risk level. For behavior fixes, prove at least
   the riskiest test fails on the old code.
5. **Verify locally:** apply the Lightweight, Standard or Critical level in `.github/copilot-instructions.md` to the whole change. Use synthetic temp roots, mock providers and real FFmpeg where relevant. Reuse valid exact-SHA/tree evidence; re-review resolved findings rather than repeating a full review. Report unavailable checks as BLOCKED.
6. **Integrate once**, only when authorized: group the reviewed fixes, commit by name and send one consolidated push to the same branch. In local-only mode leave remote PR, CI and deployments untouched. Read failed logs before acting; only retry failed jobs once after an infrastructure fix on the unchanged latest SHA.
7. **Report** per finding: confirmed or not, fix and test, then evidence for the exact SHA and remaining gates. One consolidated UAT after review. Do not merge.
