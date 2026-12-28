---
area: net
status: draft
title: "no-COI: listen(port) runs on the program's own timers, so a test's fake clock decides it"
created: 2026-12-28
why: "a program that replaces setTimeout and setInterval (as sinon and jest do) and ticks 30 s or more in the turn of listen(port) hears EADDRINUSE on a free port; if it never ticks, no 'listening' comes"
sources: [docs/adr/net/0731-without-a-table-of-ports-a-listening-process-holds-its-port-s-web-lock.md]
code: [packages/net/src/cross-realm/port-claim.ts]
---

## Context

Review of PR #1846 (2026-12-28, Chromium, a hand-made fake clock; real sinon and jest were not run):
`clock.install(); server.listen(port); clock.tick(60_000)` is `listening` in Node 24.16 and was before
that PR, `EADDRINUSE` with it. 70 ticks of 1 s with a turn between them: `listening`. No tick at all:
`listening` in Node, nothing in rifty, before the PR too.

## Question

Take the host's timers as the module loads, as `packages/runtime-js/src/builtins/timers.ts` does.
