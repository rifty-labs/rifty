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
4. **Nobody's rejection goes to the domain active when the promise was rejected**, as in Node. No JavaScript
   sees that moment: a `new Promise`, an async function and the engine reject by themselves. But the host
   tells unhandled rejections in the order they happened, so wherever the active domain changes rifty rejects
   a promise of its own (`mark`, taken at `handleRealmUnhandledRejection`): the last mark told before a
   rejection names its domain. No listener of the program hears a mark. It costs about 6 µs to make and 1 µs
   to tell in Chromium, only in a program with a domain. The engine rejects a job's promise after rifty's last
   step in that job, so that change is marked a microtask later, or by the first callback that runs before it.
   Jobs without JavaScript of the program get some there: a `.then` without a rejection handler, a promise
   returned to another. Not taken: the domain of whoever made the promise, by patching `then`, `reject`,
   `all` …: it misses `new Promise` and async functions, and is not Node's rule.
5. **`AsyncResource`** calls the `init`/`before`/`after`/`destroy` the file gave `createHook`; its ids stay
   hidden.
6. **`process.setUncaughtExceptionCaptureCallback`** and `has…` are public, as Node's file uses them.
7. **A callback's throw is dispatched where it is thrown** (`runNodeCallback`), before the ticks and promise
   jobs the callback queued, as in Node; those would run in the domain the error left. A response
   listener's throw is uncaught, not a rejection.
8. **No-COI runs programs in one realm.** `process.domain` is `null` before the module loads, as in Node, and
   again after the program (`captureNodeProcessGlobals`): loading the module keeps the Worker. A program that
   makes a domain has an async context, and the first one retires its realm (`queueMicrotask`, ADR-0636). After one that only loaded the module
   `events` is put back and the next load is a first one (`reset`).
9. **A same-realm child** shares `events`, so the module: the second process that makes a domain is refused by name.

## Consequences

- (+) gulp 5, hapi 16 and raven 2 print and exit as in Node (Chromium terminal, no-COI).
- (+) Seeded random programs enter the domains Node enters at every step (parity
  `domain/random-programs`); every other source of callbacks: `domain/callbacks`.
- (+) Without a domain, best of three, main and this (2026-12-26): a `nextTick` 44 and 44 ns, a `setImmediate`
  555 and 571 ns, a timer 235 and 249 ns.
- (-) A promise rejected in a job neither rifty nor the program has a step in (`fetch`'s, a `FileHandle`'s, with
  no `await` or `.then` on it) has no domain: its rejection is the process's. Compat `modules.md`.
- (-) A program that catches in its own `try` an error thrown in a nested `domain.run` keeps, as in Node,
  that domain entered.
