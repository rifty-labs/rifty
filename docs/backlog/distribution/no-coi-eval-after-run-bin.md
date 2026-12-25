---
area: distribution
status: draft
title: No-COI `runtime.eval` after a finished `runBin` starts no async work
created: 2026-12-24
why: a page that ran a bin and then evaluates a server gets no server and no error
sources: [PR #1475 review, probes 2026-12-24 in Chromium without COI, on main and on the branch]
code: [packages/workbench/src/workers/no-coi-program-core.ts]
---

## Context

`runBin` of a bin that exits, then `runtime.eval("require('node:http').createServer().listen(4577)")`:
eval answers `ok`, `'listening'` never fires. `http.get(url, …)` in such an eval calls neither its
callback nor `'error'`. Before the first bin both work. A next `runBin` starts normally.

Suspected, not measured: the ended bin's terminal still marks the shared process, so timers and
callbacks of the eval count as a dead process's.

## Question

Whether `runtime.eval` is a process of its own state, or a finished bin restores the one it found.
Acceptance: a no-COI row with a bin that exits, then an eval that listens and one that asks it.
