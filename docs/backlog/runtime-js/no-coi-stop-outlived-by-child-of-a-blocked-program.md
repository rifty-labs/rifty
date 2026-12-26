---
area: runtime-js
status: draft
title: "No-COI: Stop of a program stuck in a loop resolves about 1.5 s before its child's Worker ends"
created: 2026-12-26
why: "after `run.stop()` says `cancelled`, a child of the stopped program still runs: it posts messages and may write"
user_story: "As an embedder without cross-origin isolation, I want nothing of a line to run once `stop()` resolves, but today the child of a program in `while (true) {}` runs on for about 1.5 s."
sources: [docs/adr/kernel/0673-a-no-coi-child-s-worker-is-created-served-and-ended-by-the-owner.md]
code: [packages/rifty/src/sandbox-project.ts, packages/runtime-js/src/ipc/no-coi-child-host.ts]
---

## Context

Review of PR #1492 (2026-12-26), Chromium. The program starts `node leaf.cjs` (a `BroadcastChannel` heartbeat every
50 ms), then spins. Stop answers `cancelled`, `worker: 'replaced'`; the page then receives 26 to 29 more messages, the
last 1.35 to 1.52 s after. The same on `main` 476b22d484 with a plain `spawn('node', ['leaf.cjs'])` and through `sh`.
The project-command program runs in the toolchain Worker, which owns the children's Workers: blocked, it ends none, and
its own `terminate()` reaches them only when the browser gives up on it.

## Next

RED: the heartbeat row in `tests/no-coi`.
