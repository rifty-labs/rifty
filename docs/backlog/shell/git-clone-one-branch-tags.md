---
area: shell
status: draft
title: "`git clone --single-branch` brings the tags of its history, and `--depth` is one branch"
created: 2026-12-24
why: "`git describe` and version scripts find no tag after `clone --single-branch`, and nothing is said"
sources: [packages/shell/tests/git-small-verbs.integration.test.ts, git 2.53.0]
code: [packages/git/src/git.ts]
---

## Context

- A repository of two commits on `main`, tag `v1` on the first, `v2` on the second.
  `git clone --single-branch`: git leaves `v1` and `v2`, rifty none; with `--no-tags` both leave none.
- isomorphic-git's `fetch` with `singleBranch` asks for the one ref only. git asks for the pack with
  `include-tag` and then fetches the tags whose object it has.
- `--depth` implies `--single-branch` in git; rifty takes every branch, and so has the tags. Changing it
  before the tags above are fetched would lose them.
