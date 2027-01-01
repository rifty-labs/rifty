---
area: runtime-js
status: draft
title: Work already queued when process.exit() runs still executes
created: 2026-11-22
why: Node ends the process inside exit(); rifty records the terminal and the realm ends later (the drain's next tick, or the kernel's async control exit), so what the realm already queued still runs — invisible in the isolate host (output dropped, status fixed) but it costs time there, and kernel children and no-COI commands still print it.
sources: [docs/public/compat/isolate-host.md, docs/public/compat/process.md, docs/backlog/runtime-js/node-eval-queued-exit-overrides-pending-fatal.md]
code: [packages/runtime-js/src/internal/event-loop-keepalive.ts, packages/runtime-js/src/builtins/timers.ts, packages/isolate-guest/src/guest/entry.ts]
---

## Context

PR #830, module probe only: a timer created and settled between two `clearTimersSince(b)` calls can be refreshed afterwards. Not reproduced with two no-COI commands (queued microtask before `process.exit(0)`, then `savedTimer?.refresh()`).

Sandbox (ADR-0568): a member of the lifecycle class, compat ⚠️ (row "A run's lifecycle and exit status", measured in `reference/isolate-host-sandbox-lifecycle-class.md`). Owner: runtime-js. Trigger: the next process-exit change in runtime-js, or a sandbox consumer finding a file written after `process.exit()`.

Measured 2026-11-22 (PR #416), `node -e` v24.16.0 runs none of it. Who dispatches what still runs after `exit()`:

- V8: microtasks of the same checkpoint (`Promise.resolve().then(() => process.exit(0)); Promise.resolve().then(f)`),
  one an `'exit'` listener queues. JS cannot drop V8's microtask queue; only ending the isolate/Worker stops them.
- rifty: a timer ripe before the drain's first tick, a timer an `'exit'` listener arms. (`setImmediate` and fs
  callbacks no longer: since PR #468 a process already ending runs no queued immediate and the process end
  settles no fs request — no-COI `no-coi-process-exit-status.spec.ts` rows `immediate`/`fs-callback` = Node.)
  Dispatch points left: `KeepaliveTimerHandle` (`fireTimeout`, `shouldRunInterval`) and `fs-streams.ts`'s
  `queueMicrotask` — shared with kernel children. A queued
  `nextTick` after an exit in `nextTick` already does not run.
- Checked dead end for one point: settling `awaitDrain` at once (`tick()` without the macrotask hop) when a
  terminal already exists stops the isolate host's ripe timers but breaks no-COI `setImmediate` ordering
  (PR #416 external review probe).

Where it shows:

- Isolate host: guest stdout/stderr is dropped once the process has a terminal (`entry.ts` output sink; a natural
  exit takes its terminal only after what its `'exit'` listeners queued ran, as Node prints it), and the status is the terminal's, so
  `runCode` equals Node (corpus `exit-in-microtask-*`, `exit-listener-*`). Left: time — a long queued job delays the
  result, an endless one is `distribution/isolate-host-uncaught-throw-waits-for-microtask-checkpoint` (`timeout`),
  one allocating past the heap limit ends as `termination: 'memory'`. (An `exit()` inside an `'exit'` listener at a
  natural exit drops the earlier-queued microtask's output since 2026-11-29: corpus
  `exit-in-exit-listener-at-natural-exit-queued-microtask`.)
- Isolate host, the diagnostic of an uncaught throw from queued work: `queueMicrotask(() => { throw new Error('AFTER') });
  process.exit(3)` → stderr `Error: AFTER`, exit 3 (Node: empty stderr) at `c2621b50c`: the guest's `writeDiagnostic` →
  `writeHost` bypassed the output drop (same at `50c9d8bf1`). Fixed by PR #421: the realm-uncaught terminal finds the
  exit's terminal and prints nothing (`guest-seam.test.ts`).
- No-COI project command (status Node's, extra output pinned exactly in `declared:` rows of
  `tests/no-coi/no-coi-process-exit-status.spec.ts`): after an `exit()` from a microtask of `-e`, a 0 ms timer, a timer
  and a microtask an `'exit'` listener queues (a `setImmediate` and an fs callback run no more: rows = Node since PR #468); after a synchronous `exit()` or
  one in a timer, a microtask queued before it.
- The same behind an uncaught error: a microtask queued before it, or by the callback that threw, runs and prints
  behind the report (no-COI and isolate rows `report-*-queued-microtask`; a tick and its `exit()` no longer,
  2026-12-27). Isolate `runCode`/`exec`, seen 2026-11-29: a queued `then` runs before a tick that throws.
- Kernel children (COI): a microtask queued before a synchronous `exit()` or one in a timer prints (external review
  probe, PR #416; not re-measured here).

Lead, untried (PR #424 cross-review): in the isolate guest every host delivery (a timer's expiry,
an unhandled rejection) already passes one gate on the run phase and runs nothing once the run's
status is out; the runtime's terminal comes earlier — at `exit()` or a fatal thrown in a callback — and
between the two a timer already due still runs (`setTimeout(() => fs.writeFileSync('t', '1'), 0);
Promise.resolve().then(() => process.exit(2))` keeps `t` in a sandbox, Node exit 2 without it; an
endless such timer ends the run `timeout` in both hosts). Closing that gate at the terminal would match
Node on both isolate hosts for host-delivered work, and move `runCode` corpus pins of today's
divergence (they pin rifty's outcome, not Node's: a timer's `exit(0)` overriding a pending fatal,
`node-eval-queued-exit-overrides-pending-fatal`; output of callbacks due beside `exit()`), so it needs
its own contract against live Node; V8 microtasks stay out of its reach.

Twin of `node-eval-queued-exit-overrides-pending-fatal` (the fatal terminal, same deferral). Not a timing
tolerance: a fix ends the realm at the terminal (the isolate host's child sees no request then — ADR-0557 §6
removed a guest-reachable `done`) or stops rifty's dispatchers once the terminal exists (V8 microtasks stay a
ceiling).

2026-11-29 (`runtime-js/next-tick-order-as-node`, in-process `node -e` = the parity runner's kernel Worker): a 0 ms
timer beside `exit(0)` in a tick ran after the exit in 4 of 8 runs (load 20–29; the promise queued before it 8/8).
At a natural exit (that item's row 19, R6): a tick an `'exit'` listener queued (Node: never runs) printed every time, its `appendFileSync` landed 3 of 8 (load 9–16).
That tick is cut off about 1 ms in, silently (load 3–5): a relative `statSync` in `try/catch` logging `ERR` prints
neither branch (`node -e` 5/5, Workbench shell 5/5; review 11/11, 3/3), a 0 ms spin then a log keeps the log, 1 or 20 ms
loses it (5/5 each, both); a `throw` there exits 0 (`node -e` 5/5; Workbench 3–4 of 5, else `Uncaught Error`, exit 1);
the isolate runs it to the end. Not established: the Worker terminated or only its output dropped. Programs:
`runtime-js/reference/next-tick-order/programs/tick-in-exit-listener-{trycatch,spin0,spin1,spin20,throw}.cjs`.

2026-12-07 (#564, `t3/declared-race-564`): kernel children are Node's for an explicit `exit()`. The Worker
bootstrap publishes `KernelProcessSpec.awaitTermination`; `exit()` posts `control:self-exit` and blocks on
it (`Atomics.wait`) until the kernel's `_finishTerminal` terminates the Worker — V8's queue is never
drained again. `node -e` sends the frame inside `exit()` when its flush is synchronous (no `-p`, or a value
that is no promise). Node v24.16.0 600/600 `t1,exit`, `before` (row `exit-in-tick`, `node main.js` + `-e`);
parity `process/eval-exit-lifecycle` rows `exit-*` (finally, catch, queued microtasks, `await` in a timer, `-p`),
node-file COI pin `node`. Left: no-COI commands (one realm for every command); no-COI child Workers (not
built: no `awaitTermination`; open question whether a blocking `exit()` on their synchronous XHR is ended by
the parent on the frame); the isolate (one thread; above), `-p` with a promise value and a later `exit()`
(the print awaits a snapshot turn), and the fatal paths (an uncaught throw or rejection: not blocked here;
`node-eval-queued-exit-overrides-pending-fatal`, node-file `fatal-with-queued-timer`).

2026-12-07 (`t3/fatal-queued-timer`): rifty's timer dispatchers are closed. `setTimeout`/`setInterval`'s host
callback runs nothing once the process is ending (`isActiveProcessExiting()`: `exit()`, a fatal; Node's
`listOnTimeout`), so a timer due beside `exit()` or armed by an `'exit'` listener runs nothing on every host:
no-COI rows `ripe-timer`/`exit-listener-timer` = Node, isolate corpus `throw-in-timer-queued-exit-zero`, sandbox
`a timer due beside an exit() never runs`. Left here: V8 microtasks (above) and `fs-streams.ts`'s `queueMicrotask`.

2026-12-24 (ADR-0666): a kernel child with children or threads blocks in `exit()` like any other; the
unwinding path of such a realm (#614, #763) is gone with the Workers it held. `-p` with a promise value
still keeps the drain path (its print first).

2026-12-12 (#763). A queued throw in a started Worker's message handler can escape the stdout and stderr seal through a browser error event. A committed explicit end now stops fatal dispatch too. COI rows `exit-output-seal-queued-*` queue throws and rejections before exit and in the listener. Natural and called-off exits retain their own dispatch.

2026-12-25 (#1485): the fatal path, COI Workbench `node main.js`, with and without #1400 (ADR-0664) alike:
`setTimeout(() => { process.nextTick(tick); Promise.resolve().then(job); throw new Error('E'); }, 5)` with no
`'uncaughtException'` listener → rifty runs `tick` and `job` after `'exit'`, Node v24.16.0 neither. From an `EventTarget`
listener (a `MessagePort`'s too) Node runs the tick before `'exit'`, the job never.

2026-12-26 (PR #1708 review): the same for a throw of the main's own code: `Promise.resolve().then(job); throw e`, and
`import('./m.mjs'); throw e` runs `m.mjs`; Node neither, exit 1 in both.

2026-12-27 (ADR-0691 review): a no-COI `startBin` server. After `process.exit()` in a request a `finally` and a promise job
of an `'exit'` listener still write files, which are saved; their output is dropped. Node 24.16.0 writes neither.

2027-01-01: a `node main.cjs` that has ended can overwrite a project file, with no message. Chromium, no-COI SDK, memory storage,
main 93c2a836ff; Node v24.16.0. Before each, `data.json` is `original`;
`W` = `require('node:fs').writeFileSync('data.json', 'changed')`. "Row": in `tests/no-coi/no-coi-shared-with-page.spec.ts`.

| `node main.cjs` | Observed | Runs | Node | |
|---|---|---|---|---|
| `require('node:test')('writes', () => W); throw new Error('load failed')` | 7, `changed` | 3 of 3 | 7, `original` | row |
| `main.mjs`: `import test from 'node:test'; import { writeFileSync } from 'node:fs'; test('writes', () => writeFileSync('data.json', 'changed')); throw new Error('load failed')` | 7, `changed` | 3 of 3 | 7, `original` | row |
| the same and `; await null` behind the throw | not run | | 1, `changed` | no row |
| `require('node:test')('writes', () => W); require('./missing.js')` | 7, `changed` | 3 of 3 | 7, `original` | row |
| the same with `require('./dep.js')`, `dep.js` is `module.exports = ;` | 7, `changed` | 1 of 1 | 7, `original` | no row |
| `require('node:test')('writes', () => W); process.exit(3)` | 3, `changed` | 3 of 3 | 3, `original` | row |
| `Promise.resolve().then(() => W); throw new Error('load failed')` | 1, `changed` | 3 of 3 | 1, `original` | row |
| `Promise.resolve().then(() => W); process.exit(3)` | 3, `changed` | 3 of 3 | 3, `original` | row |
| `setTimeout(() => { Promise.resolve().then(() => W); process.exit(3) }, 5)` | 3, `changed` | 3 of 3 | 3, `original` | no row |
| `setTimeout(() => { Promise.resolve().then(() => W); throw new Error('x') }, 5)` | 1, `changed` | 3 of 3 | 1, `original` | no row |
| `process.on('exit', () => { Promise.resolve().then(() => W) }); Promise.resolve().then(() => process.exit(3))` | 3, `changed` | 3 of 3 | 3, `original` | no row |

#2172 (closed, not merged) made `assertGuestAlive` throw from the command's terminal on. Chromium, no-COI, memory storage,
2026-12-31, load 20–40, #2172 at 253faa2074 against its merge base 646d7f41be. `exit.js`: `process.exit(3)` in a 20 ms timer;
`throw.js`: a throw in a timer; `sync.js`: `process.exit(3)` at once; `natural.js` ends by itself.

| The page, by `runtime.eval` | Commands | Base | #2172 |
|---|---|---|---|
| a server whose handler writes a file with no `try`; one client, 50 ms between requests | 15 of each | 0 failures, Worker never replaced | Worker replaced at the 4th `exit.js`: 502, then 503 to the end |
| writes a file at each `MessagePort` message, no pause | 10 of each | 0 writes lost | lost: `exit.js` 3365, `throw.js` 2061, `sync.js` 10, `natural.js` 0 |

A program that writes again when its write fails, `process.exit(0)` its last line; `w` is `() => fs.writeFileSync(F, 'x')`, `F` holds
`original`. "Never ends": until a Stop, which replaced the Worker; `runtime.eval`, file reads and the page's server did not answer.

| Program | Base | #2172 | Main 93c2a836ff, 2027-01-01, 1 run | Node |
|---|---|---|---|---|
| `Promise.resolve().then(() => { for (;;) { try { w(); return } catch {} } })` | 0, `x` | never ends | 0, `x` | 0, `original` |
| `(async () => { await null; for (;;) { try { w(); return } catch { await null } } })()` | 0, `x` | never ends | 0, `x` | 0, `original` |
| `const save = () => Promise.resolve().then(w).catch(save); save()` | 0, `x` | never ends | 0, `x` | 0, `original` |
| `const save = () => fs.promises.writeFile(F, 'x').catch(save); Promise.resolve().then(save)` | 0, `original` | ends, 0 | 0, `original` | 0, `original` |
| `const save = () => { try { w() } catch { process.nextTick(save) } }; Promise.resolve().then(save)` | 0, `x` | ends, 0 | 0, `x` | 0, `original` |
| `const save = () => { try { w() } catch { setTimeout(save, 10) } }; Promise.resolve().then(save)` | 0, `x` | ends, 0 | 0, `x` | 0, `original` |
| `(async () => { await null; for (let i = 0; i < 3; i++) { try { w(); return } catch { await null } } })()` | 0, `x` | ends, 0 | 0, `x` | 0, `original` |

Acceptance for the next attempt: both rows of the page's table and the seven programs.

## Challenge

challenge: 2026-11-22 — finding capture; no premise critic (README §Challenge)
