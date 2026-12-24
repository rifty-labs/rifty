---
area: runtime-js
status: draft
title: Node's `timers/promises` APIs taking a `signal` behave as Node's on every host
created: 2026-11-26
why: rifty's `timers/promises` checks no delay or options
epic: isolate-guest-web-api
sources: [docs/adr/distribution/0579-isolate-guest-eventtarget-event-customevent-abortcontroller-and-abortsignal-are-node-v24-16-0-s-event-target-js-and-abort-controller-js.md, PR-472, PR-468]
code: [packages/runtime-js/src/builtins/timers.ts, packages/isolate-host/tests/abort-event-target.test.ts, docs/backlog/runtime-js/reference/signal-apis-probe.cjs]
---

## Context

Carrier of the rest of I3 of goal `isolate-guest-web-api` («Node's APIs taking a `signal` … equal
Node in the guest»), with unit E (`events.on`/statics; PR #482, ADR-0580) and unit 7
of goal `node-streams-as-in-node` (the classes, `events.once`,
`addAbortListener`; PRs #472, #494, ADR-0579). After that unit (manager's decision, 2026-11-26).

Measured 2026-11-26, Node v24.16.0, probe `reference/signal-apis-probe.cjs` (its header: commands);
isolate = `sandbox.exec` on PR #472 (Node's `AbortSignal` in the guest); in-process = the parity
runner (rifty's browser-host code over Node's native `AbortSignal`, the browser hosts' code path).
Both rifty columns are equal on every row (the `{signal: 1}` row: measured by hand in the isolate, `runCode` of
`require('timers/promises').setTimeout(1,'v',{signal:1})`). Rows marked † are not this item's: → Acceptance 5a (`reference/fs-async-op-io-rounds/unit-7-fs-signal.md`) / PR #494 (unit 7's second PR, manager 2026-11-29), which owns their result; their rifty column is the state before that PR:

| call | Node | rifty (isolate, in-process) |
|---|---|---|
| `timers/promises.setTimeout('x','v')` | `ERR_INVALID_ARG_TYPE` (`"delay"`) | resolves `'v'` after a `TimeoutNaNWarning` |
| `setTimeout(1,'v',null)` | `ERR_INVALID_ARG_TYPE` (`"options"`) | `TypeError` without `code` |
| `setTimeout(1,'v',{ref: 1})` | `ERR_INVALID_ARG_TYPE` (`"options.ref"`) | resolves `'v'` |
| `setTimeout(1,'v',{signal: 1})` | `ERR_INVALID_ARG_TYPE` (`"options.signal"`) | `signal.addEventListener is not a function`, then an uncaught `signal.removeEventListener is not a function` ends the process |
| † `fs.readFile(f,{signal: aborted},cb)` | `AbortError` | the data |
| † `fs.readFile(f,{signal},cb)`; `abort()` right after | `AbortError` | the data |
| † `fs.readFile(f,{signal: {}},cb)` | `ERR_INVALID_ARG_TYPE` (`"options.signal"`) | the data |
| † `fs.promises.readFile(f,{signal: aborted})` | `AbortError` | the data |
| † `fs.promises.writeFile(g,'x',{signal: aborted})`, `fs.writeFile(…, cb)` | `AbortError`, no file | resolves; the file is written |
| † `fs.promises.appendFile(…, {signal: aborted})` | `AbortError` | resolves; written |
| † `fs.writeFile(f,'xyz',{signal},cb)`; `abort()` right after | `ABORT_ERR`, file size 0 | success, size 3 |
| † `fs.promises.writeFile(f,'xyz',{signal})`; `abort()` in a microtask | `ABORT_ERR`, size 0 | resolves, size 3 |

The abort rows (Node's `AbortError`, `cause` the reason) are delivered 2026-12-24 (ADR-0661): parity
`errors/internal-errors-one-copy`, isolate `packages/isolate-host/tests/abort-event-target.test.ts`. Before PR #472 the isolate rows stopped at
`NotImplementedError('isolate-host.AbortController')`; with Node's classes the fs rows became a silent
wrong result there. All fs `signal` behaviour — every † row, and what an abort after the call leaves
on disk — is Acceptance 5a, delivered by PR #494 (its declared remainder: `runtime-js/fs-async-op-io-rounds`).

Node's behavior source: v24.16.0 `lib/timers/promises.js` (`cancelListenerHandler`,
`AbortError(undefined, { cause })`, `validateNumber`/`validateObject`/`validateAbortSignal`/
`validateBoolean` before scheduling, `kResistStopPropagation` listeners).

An earlier listener's `stopImmediatePropagation()` no longer hides an abort from
`timers/promises` in a Worker, the isolate and the no-COI realm (`resistingOnceOptions`, 2026-12-24; parity
`timers/promises-abort`).

## Question

What is left, Node's `lib/timers/promises.js` whole or by hand:

- the first four rows (checks of the delay and the options);
- a call aborted while it waits rejects some microtasks earlier than Node's (`setTimeout`: isolate after 1, Node
  after 6; `setInterval`: 2 and 4: Node removes its listener in a `finally`); aborted before the call: the same turn;
- `setInterval` keeps no ticks between two `next()`: after a pause and an abort Node yields the tick it holds, rifty
  rejects at once;
- the loader hosted in Node without `installAbortSignalPatch`: `stopImmediatePropagation()` hides the abort still;
- `fs/promises` `readFile`/`writeFile` with an aborted signal and `Error.stackTraceLimit = 3`: Node's stack has the
  caller, rifty's own frames fill it.

## Challenge

challenge: 2026-11-26 — none (finding capture; README §Challenge)
