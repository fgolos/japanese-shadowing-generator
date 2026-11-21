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
3. **Fix narrowly.** Only what the review names, plus bugs directly caused by the fix. Keep the design, UI and
   unrelated behaviour unchanged.
4. **Regression tests** for every confirmed finding. Prove at least the riskiest one fails on the old code.
5. **Verify**: `npm run check:mojibake`, `npm test`, `npm run test:eval`.
6. **Push** to the same branch (message in a file, files staged by name) and wait for CI (`gh pr checks`).
7. **Report** per finding: confirmed or not, the fix, the test added; then results and CI. Do not merge.
