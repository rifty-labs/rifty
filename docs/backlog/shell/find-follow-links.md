---
area: shell
status: draft
title: "`find -L` / `find -H` (follow links) throw NotImplementedError"
created: 2026-12-09
why: The VFS has links now (ADR-0596); `find` walks only as `-P` (never follow), so a GNU `find -L` over a pnpm-style tree fails loudly
sources: [ADR-0596]
code: [packages/shell/src/commands/_find-expression.ts, packages/shell/src/commands/find.ts]
---

## Context

`_find-expression.ts` `parseFind`: a leading `-H`/`-L` → `NotImplementedError('shell.find.-H' |
'shell.find.-L')`; `-follow` and `-xtype` likewise; `-P` (the GNU default) and `-type l` work. GNU
behavior for `-L`/`-H` (loop detection, `-type` on the target) not recorded yet: add rows to
`packages/shell/fixtures/find/capture.mjs`.

## Challenge

challenge: 2026-12-09 — finding capture; no premise critic (README §Challenge)
