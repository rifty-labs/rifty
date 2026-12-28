---
area: kernel
status: draft
title: "`Worker#terminate()` delivers what the thread sent before it, as Node"
created: 2026-12-10
why: Node drains a Worker's ports at its exit, so a message, a fatal error or the thread's own exit code already sent before `terminate()` reach the owner; rifty's SIGKILL cuts them (a lost `'message'`, a lost `'error'`, `'exit'` 1 for a thread that exited 5)
sources: [PR #759 review 2026-12-10, PR #657, tests/browser-unit/fixtures/worker-terminate-cut-programs.ts]
code: [packages/kernel/src/process-manager.ts, packages/runtime-js/src/builtins/worker_threads.ts]
---

## Context

node-file rows `worker-threads-terminate-cuts-{message,error,exit-code}` (COI;
`nodeStdout` records Node's line, the pin rifty's outcome — a drain reds the
pin). Compat process.md «What a thread sent before `Worker#terminate()`» ⚠️.

| row | Node 24.16.0 | rifty (COI kernel child) |
|---|---|---|
| `message`: thread posts `a`, `b`; owner terminates on `a` | `message a / after call / message b / exit 1 / settled 1` | `message b` absent |
| `error`: thread throws, owner blocks 300 ms, then terminates | `message up / after call / error boom / exit 1 / settled 1` | as Node since PR #888 (pin `node`) |
| `exit-code`: thread `process.exit(5)`, owner blocks 300 ms, then terminates | `exit 5 / settled 5` | `exit 1 / settled 1` |

Counts: each cell one outcome — Node 20/20 unloaded and 40/40 beside 20 busy
loops (20 cores); rifty PR #759 head 20/20 unloaded and 40/40 under the same
load, main 10/10 (`message`, `error`).
`error` before/after PR #888 (2026-12-18, COI, 10 runs each, load 15–54): main
`99ea1ba5d` no `'error'` 10/10; #888 head `5d1c056ca` Node's line 10/10; that
head with main's `runtime-js/src/builtins/node-entry.ts` no `'error'` 10/10. By
reading (PR #888 round-3 reviews): main's `entryOrigin` resolved the thrown entry
again, a sync file read served by the owner realm, which spins 300 ms and then
kills the thread inside `terminate()`; `ipc:error` was never posted. #888 dropped
that re-resolve: the thread posts `ipc:error` during the spin and it reached the
owner 20/20 (head `aa729a8e3`, load 6–10), 100/100 with the owner on a starved
core (`taskset -c 0` beside a spinner, `6dcdb6411`; Node there 100/100 its line;
`message`, `exit-code` keep the cut 100/100). The row no longer exercises the cut.
Why that frame survives the kill while `b` in `-message` does not is not
established: before `_closeControl()` the kernel handles `ipc:message` and
`ipc:error` alike (`process-manager.ts` `_startIpc`); one reading is that a
thread that finished sealed its control and the cut waits for that seal.
The reading holds: a thread whose fatal error parked it as `exit()` does (tried in #1726), so posted
`ipc:error` and sealed no control port, lost `'error'` in this row. So a thread's fatal unwinds, and
what it had queued may run.

Node: `node --expose-internals -p "require('internal/worker').Worker.toString()"`
(v24.16.0) — `[kOnExit]` runs `drainMessagePort(this[kPublicPort])` and
`drainMessagePort(this[kPort])`; `terminate()` is `this[kHandle].stopThread()`.

rifty (by reading, `process-manager.ts`): `kill` → `killRecordTree` →
`_terminate` accepts the `signal` outcome, starts a stdio cut and stops the Worker.
`_scheduleTerminalFinish` (host timeout 0) → `_finishTerminal` → `_closeControl()`.
- message / error: `ipc:message` / `ipc:error` frames still queued on the
  control port when it closes are dropped.
- exit code: even a `control:self-exit` read after the kill is refused —
  `_settleAfterStdio` → `_acceptOutcome` keeps the `signal` outcome accepted
  first (ADR-0347 single outcome).

PR #657 (#649) ordered the Worker's exit message vs its control port (the
control seal, natural end only). Here every lost frame and the self-exit share
the one control port: what's missing is reading its queue before close, without
letting thread code run after the stop. PR #763 drains committed stdio separately (ADR-0340).
It leaves this control-port decision and the accepted status unchanged.
Related: `kernel/sigkill-escalation-after-accepted-outcome`.
node-file row `worker-error-terminate-race` (terminate at the thread's message,
the thread throwing right after) is this cut's racing form. Node races there
(stalled core: no `'error'` 109, message first 61, `'error'` first 20 of 190);
so does rifty since #888 (starved core, 100 runs: main `99ea1ba5d` 100 no
`'error'`; #888 `6dcdb6411` 91 / 9 message first; that head with main's
`node-entry.ts` 100 no `'error'`). Pin `invariant`: Node's `TERMINATE_RACE` on
both sides, stderr and status as Node; a drain keeps it.

## Question

Can the kernel deliver, on a SIGKILL'd worker, every frame the thread posted
before the kill (`ipc:message`, `ipc:error`, `control:self-exit` on the control
port) while no thread code runs after `terminate()`, as Node's `stopThread` +
`drainMessagePort`? Does the exit-code cell need ADR-0347's single-outcome rule
changed for a self-exit already sent before the kill?
