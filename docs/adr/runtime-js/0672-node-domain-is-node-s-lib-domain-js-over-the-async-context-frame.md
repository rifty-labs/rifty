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

1. **The file** is generated unedited from the pinned source (ADR-0574, `check:node-domain-drift`). With
   what carries it (`builtins/node-domain/domain.ts`, `domain-context.ts`) it is `node-domain.js`, 4 KB
   gzipped, read by the first `require('domain')` (ADR-0640): the start bundle has no room for it.
2. **The carrier.** Every scheduler already keeps the frame of the call and runs the callback in it.
   Node enables its hook at the first `new Domain`; there `carryDomains` makes the cell's `c` an accessor
   that gives the frame with the active domain in it, and takes over `runInFrame`, which now enters and
   leaves that domain. No queue holds a domain. Timers, immediates and ticks call the program directly
   (its stack shows no frame of rifty's), so each asks once a callback whether a domain was made.
3. **An error leaves a run**: its domain stays entered until the error's handlers ran, as Node skips the
   `after` hook. A promise job is over before its error is reported, as in Node: a throw in a
   `queueMicrotask` callback is no domain's.
4. **A rejection nobody handles is the process's**, in every domain: `unhandledRejection`, or exit 1. Node
   gives it to the domain active when the promise was rejected. No JavaScript sees that moment: a
   `new Promise`, an async function and the engine reject by themselves. Two ways to infer it were built,
   measured on 27 sources of rejections and dropped (backlog `runtime-js/domain-unhandled-rejections`):
   - *Wrappers* of `then`, `reject`, `all` … that note who made the promise: 10 of 27 as in Node; `new Promise`
     and async functions are missed, and 2 went to a wrong domain.
   - *Marks*: rifty rejects a promise of its own wherever the active domain changes, and the last mark told
     before a rejection names its domain. 27 of 27, but wrong where the engine runs a job with no JavaScript of
     rifty's in it, and silently:
     - `d.run(() => queueMicrotask(() => {})); Promise.try(() => ({ then(_, no) { no(Error('outside')) } }))`:
       of nobody, so Node exits 1; `d` heard it, exit 0;
     - `async function* f() { yield* [Promise.reject(Error('bad'))] } d.run(() => f().next())`: `d`'s in Node;
       the process ended with 1;
     - `a.run(async () => { await null; b.enter(); return Promise.reject(Error('returned')) })`: `a`'s in
       Node; `b` heard it.

   Without either 3 of 27 are as in Node, those that are of no domain there. The rest differ in one way, which
   a program sees at once, and none reaches a wrong domain.
5. **`AsyncResource`** calls the `init`/`before`/`after`/`destroy` the file gave `createHook`; its ids stay
   hidden.
6. **`process.setUncaughtExceptionCaptureCallback`** and `has…` are public, as Node's file uses them.
7. **A callback's throw is dispatched where it is thrown** (`runNodeCallback`), before the ticks and promise
   jobs the callback queued, as in Node; those would run in the domain the error left. A response
   listener's throw is uncaught, not a rejection.
8. **No-COI runs programs in one realm.** `process.domain` is `null` before the module loads, as in Node, and
   again after the program (`captureNodeProcessGlobals`): loading the module keeps the Worker. A program that
   makes a domain has an async context, and the first one retires its realm (`queueMicrotask`, ADR-0636). After each program
   `events` and the cell are put back, and the next load is a first one (`reset`): the file gives `process`
   listeners as it loads.
9. **A same-realm child** shares `events`, so the module: the second process that makes a domain is refused by name.

## Consequences

- (+) gulp 5, hapi 16 and raven 2 print and exit as in Node for a thrown error or an `'error'` event (Chromium
  terminal, COI and no-COI).
- (+) Seeded random programs, whose rejections are all handled, enter the domains Node enters at every step (parity
  `domain/random-programs`); every other source of callbacks: `domain/callbacks`.
- (+) Without a domain, best of six alternating runs, main and this (2026-12-26): a `nextTick` 33 and 33 ns,
  a `setImmediate` 586 and 582 ns, a timer 276 and 276 ns.
- (-) A hapi 16 handler that leaves a promise rejected and unhandled (`Promise.reject()`, a throw in an async
  function) ends the server; Node answers 500. Compat `modules.md`, parity `domain/rejections-to-process`.
- (-) A program that catches in its own `try` an error thrown in a nested `domain.run` keeps, as in Node,
  that domain entered.

## Corrections

- 2026-12-27 — §8: the first async context no longer retires the realm: `queueMicrotask` is the global's own there
  (ADR-0703 §4), and its wrapper ends with the program (ADR-0636 §5). `no-coi-shared-realm.spec.ts`.
