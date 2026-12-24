# ADR 0672: node:domain is Node's lib/domain.js over the async context frame

Status: Accepted
Date: 2026-12

> TL;DR: `node:domain` is Node v24.16.0's own file; the domain travels in the async context frame of ADR-0636, and a program that never creates a domain pays nothing.

## Context

gulp 5 (through async-done), raven 2, hapi 16, tap and older code load `domain`. Node's file needs three
things of the runtime: `async_hooks` to enter a callback's domain before it and leave it after, the
uncaught-exception capture callback, and the domain of a promise that nobody handled. rifty has no
`createHook` (backlog `runtime-js/async-hooks-silent-stubs`).

## Decision

1. **The file** is generated unedited from the pinned source (ADR-0574, `check:node-domain-drift`), and
   is in the bundle: about 2 KB gzipped, less than a file of its own would cost every host
   to serve.
2. **The carrier.** Every scheduler already keeps the frame of the call and runs the callback in it.
   Node enables its hook at the first `new Domain`; there `carryDomains` (`io` `util/domain-context.ts`)
   makes the cell's `c` an accessor that gives the frame with the active domain in it, and takes over
   `runInFrame`, which now enters and leaves that domain. No scheduler knows of domains, the `nextTick`
   queue neither.
3. **An error leaves a run**: its domain stays entered until the error's handlers ran, as Node skips the
   `after` hook. A promise job is over before its error is reported, as in Node: a throw in a
   `queueMicrotask` callback is no domain's.
4. **`AsyncResource`** calls the `init`/`before`/`after`/`destroy` the file gave `createHook`; its ids stay
   hidden.
5. **`process.setUncaughtExceptionCaptureCallback`** and `has…` are public, as Node's file uses them.
6. **A callback's throw is dispatched where it is thrown** (`runNodeCallback`), before the ticks and promise
   jobs the callback queued, as in Node; those would run in the domain the error left. An HTTP request
   listener's and a response listener's throw is uncaught, not the client's answer or a rejection.

## Consequences

- (+) gulp 5, hapi 16 and raven 2 print and exit as in Node (Chromium terminal, no-COI).
- (+) Seeded random programs enter the domains Node enters at every step (parity
  `domain/random-programs`); every other source of callbacks: `domain/callbacks`.
- (+) Without a domain, best of three, main and this: a `nextTick` 127 and 111 ns, a `setImmediate` 955 and
  999 ns, a timer 618 and 564 ns.
- (-) A promise that only the engine sees (an async function's that nobody awaits and no domain method
  returned) has no domain: its rejection is the process's. Compat `modules.md`.
- (-) A program that catches in its own `try` an error thrown in a nested `domain.run` keeps, as in Node,
  that domain entered.
