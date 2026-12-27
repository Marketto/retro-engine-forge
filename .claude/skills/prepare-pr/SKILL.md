---
name: prepare-pr
description: Get a reviewed block of commits ready for a pull request to the target project - the human reads every change and creates or rewords each commit with their own message from the cards' points, the checker passes, the human writes the PR description with the AI disclosure. Use when a block passed testing and double review.
---

# Prepare the PR

1. Confirm: `forge ready --range <main>..<branch>` says every commit READY (context R30–R31, evidence R12, cards R24,
   fix tested in game R17, regressions unchanged R32); double review closed (R19); final
   review of the whole PR done (R39); `forge proofs coverage` without
   gaps, or with the gaps told to the human (R34); whole series played (R37); AI policy re-read (R0).
2. One commit at a time (skill `present-commit`, R35). **The human** creates or
   rewords the commit (`git commit`, `git rebase -i` with `reword`) with their own message (R2, R3, R29). Do not run
   these for them. If they ask you to apply a text they wrote, do it as in R38: backup branch, identical tree.
3. `forge check --range <main>..<branch>`: 0 errors, no `DRAFT`, no co-author or generator trailers.
4. Give the human `templates/pr-description.md`; they write the description, including the AI disclosure (R1).
5. `forge presend <branch> --commits <n>`: no problems. Show its output: the human's approval is for that push only, with
   that tip (R41).
6. The human pushes and opens the PR. Afterwards: changes to the branch only with their approval (R22); new fixes go
   to the next PR (R21). Comments from the reviewers: skill `answer-review`.
