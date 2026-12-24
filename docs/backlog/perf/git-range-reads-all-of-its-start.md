---
area: perf
status: draft
title: "`git log a..b` of a few commits reads all history of `a`"
created: 2026-12-24
why: the time grows with the history, not with the range; git needs milliseconds
user_story: As an agent, I want `git log origin/main..` to answer at once in an old repository, but today it takes as long as the whole log
sources: ["PR #1480"]
code: [packages/git/src/history.ts]
---

## Context

Range of eight commits at the tip, 3,000 commits, Node, repository on disk, load about 70: 0.3-0.6 s CPU,
as much as the whole `git log`. No worse than before #1480, which read both histories.

Not a bug: only all history of `a` proves that `a` does not reach a commit when dates run backwards.
git stops early and is wrong there (compat row `log`).

## Acceptance

- The same range reads a number of commits that does not grow with the history, when dates are in order.
- The row of `history.test.ts` with clocks far behind keeps its answer.
