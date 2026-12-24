---
area: shell
status: draft
title: git branch <name> [<start>] does not make a branch
created: 2026-08-15
why: git's warning about commits left behind advises `git branch <new-branch-name> <id>`; rifty refuses it and names `git checkout -b`
sources: [PR #260 re-cut 9 fixture debugging]
code: [packages/shell/src/commands/_git-branch.ts]
---

## Context

`git branch` with any name exits 128 with `Not implemented: git.branch.<x>` and changes nothing;
`checkout -b <name> [<start>]` is the way to make a branch. Until #1417 the name was dropped: the list
was printed with exit 0.

Contract sketch: `git branch <name> [<start>]` creates at HEAD or the start (no switch, tracking as
`checkout -b`), duplicate
name → real git's `fatal: a branch named '<name>' already exists` (exit 128);
unsupported flags stay loud `NotImplementedError('git.branch.<flag>')`; RED
first via frozen native fixtures.
