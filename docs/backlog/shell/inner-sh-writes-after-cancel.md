---
area: shell
status: draft
title: "What an inner `sh` runs writes after 130 or 124, and its background list stops short"
created: 2026-12-27
why: "after Ctrl+C or `timeout` a command inside `sh -c` still overwrites the next command's file, while a list left in the background there never finishes"
sources: [https://github.com/rifty-labs/rifty/pull/1727, ADR-0089, ADR-0256, ADR-0667]
code: [packages/shell/src/shell.ts, packages/shell/src/foreground-sh.ts, packages/shell/src/commands/_timeout.ts, packages/shell/src/fds.ts]
---

## Context

PR #1727 takes the writers from a command the shell left behind; what an inner `sh` runs keeps
them. Measured 2026-12-27 on `Shell` over `MemoryFsSync`, main `06b683cb90` and that PR alike;
`late` and `job` ignore the cancel. "Prompt": no `awaitAbortSettlement`; both Workbench hosts set it.

1. **Late write.** Prompt Ctrl+C of `sh -c 'late >log'`, `sh -c 'late' >log`, `sh late.sh`: 130, then
   `late` writes over the next `echo OK >log`. `timeout 0.01 sh -c 'late >log'`: 124, then the same,
   supervised too.
2. **Write held by the mutation guard.** A guard that answers later, in no order: a write it took
   before the end lands after the next command's. `timeout .05 sh -c 'echo OLD >log'`,
   `timeout .05 cp source log`, prompt Ctrl+C of `cp source log`, `touch new`. With a guard in arrival
   order (Workbench, ADR-0667) `OK` stays, but `touch` still creates its file after 130.
3. **Background list cut.** `sh -c '(late; echo DONE) >log & slow'`, Ctrl+C during `slow`: `DONE` is
   never written, nor is `made` of `sh -c 'late && touch made & slow'`, supervised or not. Linux (dash
   and bash, a live session leader) writes both.

On Linux Ctrl+C leaves a job of `sh -c` running, and `timeout` ends it with its group: `(printf A;
sleep .7; echo B) >log &` gives `AB` after the key, `A` after `timeout .3`. So one "caller has left"
mark on the inner shell is wrong: `524c01f8de` had it and lost `B` after a prompt Ctrl+C.

Related: `background-job-model.md` (a job outlives its `sh -c`), `killed-git-goes-on.md`.

## Question

What tells an inner shell's foreground from its jobs, and a key from `timeout`, when their writers
are taken away? And who withdraws a mutation the guard already holds?
