---
area: shell
status: draft
title: git commit counts the fewest changed lines, git those of its diff
created: 2026-12-26
why: "after `npm install` of four packages `git commit` says `907 insertions(+), 1 deletion(-)`, git `4708 insertions(+), 3802 deletions(-)`"
sources: [host git 2.53.0 and 2.56.1, package-lock.json of 30334 lines, PR #1596 review]
code: [packages/git/src/line-count.ts, packages/git/src/commit-tree.ts, packages/git/src/line-diff.ts]
---

## Context

git does not always look for the fewest lines, and its summary counts what its diff shows.
`countLines` counts the fewest: the numbers of `git diff --minimal`. Mostly a long file changed in
many places tells them apart, but nine lines can: `aaaa=aaaa` to `====`, a line each, is +4 -9 in git
and +3 -8 here. `lineDiff` shows git's lines since
`diffLines(…, 'most')`, so the summary of a commit and its patch can disagree here.

## Question

Whether `countLines` counts the changes of `diffLines(…, 'most')`; then its own search for the
fewest has no user.
