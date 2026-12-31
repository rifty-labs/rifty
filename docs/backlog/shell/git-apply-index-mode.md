---
area: shell
status: draft
title: shell git apply reads the mode of an `index` line as git does
created: 2026-12-31
why: rifty skips the mode after `index <old>..<new>`; git refuses a bad one (128) or a file of another type (1), rifty applies (0)
sources: [git 2.53.0 on Linux, docs/backlog/shell/git-apply-through-link.md, docs/public/compat/git.md]
code: [packages/shell/src/commands/_git-patch.ts, packages/shell/tests/git-apply-generated.integration.test.ts]
---

## Context

Found by the random broken-patch run of A21 (`git-apply-generated.integration.test.ts`,
`PATCHES=2000`: seeds 242, 253, 267, 793, 1502 put a byte wrong in an `index` line). `sectionsOf`
takes every `index ` line as one it does not read (`unread`). git 2.53.0 parses its mode. Probe
(scratch repo, file `x` = `a\n` mode 644, patch `diff --git a/x b/x` / `index 7898192..6178079 <mode>`
/ `-a` `+b`):

| mode | git 2.53.0 | rifty |
|---|---|---|
| `100644` | 0, `x` = `b` | 0, same |
| `100755` | 0, `warning: x has type 100644, expected 100755`, no chmod | 0, no warning |
| `120000`, `0` | 1, `error: x: wrong type`, `x` kept | 0, `x` = `b` |
| `100,44`, `/00644` | 128, `error: invalid mode on line 2: …`, nothing applied | 0, `x` = `b` |

Silent where git refuses. Reach: a hand-edited or damaged patch; `120000` also a patch of a link
applied over a file. Sibling `git-apply-through-link`: its rows over a link hang on this too. An
edit of `x`, a link, by a patch of `git diff` (`index … 100644`): git `error: x: wrong type`, 1;
without the `index` line `patch failed: x:1`. Until fixed, the random run leaves `index` lines whole. No match in
backlog titles/`code:`, traps, ADR §Declined concepts.

## Question

All three answers of git are owed (128, 1, the warning). Open: what mode of the VFS file is compared
— its type from `lstat`, its exec bit as `core.fileMode` says?

## Challenge

challenge: none — factual capture.
