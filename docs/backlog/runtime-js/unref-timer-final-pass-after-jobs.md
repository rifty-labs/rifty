---
area: runtime-js
status: draft
title: an unref'd timer due during jobs queued after the releasing callback misses Node's final timers pass
created: 2026-12-24
why: Node's timers pass that ends a poll/check turn reads the time after every job of the turn; rifty reads it after the callback that released the loop, so a timer due during later jobs never runs.
sources: [docs/public/compat/process.md]
code: [packages/runtime-js/src/internal/event-loop-keepalive.ts, packages/runtime-js/src/builtins/timers.ts]
---

## Context

Owner: runtime-js. Trigger: a program whose last callback leaves an `unref()`'d timer pending and keeps
working in a later job, or the next change to `event-loop-keepalive.ts` `idle`.

Since #935 the keepalive takes the moment its loop went idle from Node's last timers pass: a timer
callback's own pass time, none after the entry, and for an immediate or I/O callback the time the
turn ends. It reads that time in a microtask queued when the count reached 0 (`idle` → `read`).
Jobs queued behind that microtask are not counted: a host promise's own reaction releases (`hold`),
so the guest's `.then`/`await` continuation runs after the read, and so does a microtask the callback
queues itself.

Node v24.16.0, 2026-12-24, 20 of 20 runs each print `U`; rifty parks it (never runs):

- `require('fs').promises.readFile('.').catch(()=>{setTimeout(()=>out('U'),1).unref();busy(10)})`
- `setImmediate(()=>{setTimeout(()=>out('U'),1).unref();queueMicrotask(()=>busy(10))})`

(`out` writes stdout, `busy(ms)` spins.) The busy work in the callback itself is counted (parity
`timers/unref-at-idle` rows `immediate-busy-past-due`, `fs-busy-past-due`).

Fix shape: read after the turn's last job. Chromium has a task that runs then, ahead of a due timer
(`scheduler.postTask` at `user-blocking`). A Node host's check phase runs after its due timers, one
turn late, so the isolate host needs another signal.

## Challenge

challenge: 2026-12-24 — finding capture; no premise critic (README §Challenge)
