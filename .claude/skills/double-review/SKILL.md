---
name: double-review
description: Run the two independent reviews of a block of commits - project rules and style (format, naming, comments, constructs, one change per commit) and correctness (matches the original's disassembly, no regressions in other games of the engine) - and the final review of the whole PR, commits already sent included. Use before a block becomes a PR (R19) and before every send (R39).
---

# Double review

Spawn two reviewers **in parallel and independently** (agents `rules-reviewer` and `correctness-reviewer`). Give each
the commit range, the checkout path, `project-rules.md` and the cards; **do not** give them your conclusions or the
test results.

- Rules reviewer: R0 (`project-rules.md`), R4–R8, R13, R20, R40, plus `forge check` output.
- Correctness reviewer: each change against the original's assembly (the reviewer reads it in `ORIGINAL_EXE`, not only
  the card), the other paths of the same routine, shared code used by other games of the engine, the regression results;
  flags anything the assembly does not support.

Collect findings as `commit | finding | severity | fix`. Apply fixes, rerun the tests (R17) and review the changed
commits again. The block closes when both reviews have no open findings.

## Final review of the whole PR (R39)

When the blocks are closed and before every send, new commits on an open PR included:

1. Same two reviewers, on the range of the **whole PR** (`<main>..<branch>`), read as one diff and not commit by commit:
   `git diff <main>...<branch>`. Tell them which commits are already sent.
2. They look for what a single block does not show: something forgotten (a case, a game, a caller of a changed function),
   code left double or useless by a later commit (R40), functions changed by different commits that affect each other.
3. Every finding is only a **suspicion** until it is verified on the original executable of each game (R12, R33). Do that
   before touching the code: the original may do the same.
4. Give the human the table `suspicion | commits | original: routine and address | outcome`, the outcome being **defect**
   (fixed and tested again, R17), **same as the original** (nothing changes) or **postponed** (why, and where it is noted).
   What cannot be verified is postponed, not fixed by guess.
5. A fix for a commit already sent is a new commit, or what the reviewers asked for (R21, R22).
