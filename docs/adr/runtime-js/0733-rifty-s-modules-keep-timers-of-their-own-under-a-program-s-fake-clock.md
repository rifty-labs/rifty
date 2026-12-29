# ADR 0733: Rifty's modules keep timers of their own under a program's fake clock

Status: Accepted
Date: 2026-12

> TL;DR: `installTimerGlobals` keeps the timers it installs; `net`, `io` and the builtins import them from `realm-timers.ts` by the names of the globals. A lint rule refuses the bare global there.

## Context

A test's fake clock (sinon, jest, vitest) puts its own `setTimeout`, `setInterval`, `setImmediate`, `queueMicrotask`, `Date` and `performance.now` over the program's. Node's built-in modules have theirs from before, so `http`, `child_process` and `fs` go on. rifty's modules read the global names at the call: a request got a socket, then nothing; `exec` never reported.

Rifty's timers are not the host's either: they hold the process while they run and end with it.

## Decision

1. `keepTimers` puts the installed timers in the realm's record. `packages/io/src/util/realm-timers.ts` exports functions of the globals' names that call them. In a realm without a program they call the global of now.
2. `queueMicrotask` there is the engine's, captured on load; the job runs in the async context of the call, as the global's.
3. What Node takes from the program stays the program's: `fetch` (undici) reads the global timers, `console.time` the program's `process.hrtime`.
4. The record has the machine's `Date.now` and `performance.now` too (`dateNow`, `now`): for WASI's clocks, the shell's turns, a request's limit. A module that is there before every program captures its own: the ring between two realms, the stores. These stamp files so, as the operating system does under Node.
5. biome's `noRestrictedGlobals` refuses the bare names in `net`, `io`, the builtins, `kernel`, `shell` and `vfs`. It sees names only: a bare `Date.now()` or `performance.now()` there passes it (a GritQL rule could refuse them; biome takes such plugins from version 2, we have 1.9.4). `globalThis.setTimeout` says that the global is meant; a comment beside it says why.
6. A page's start reads `@riftydev/io/internal` and has no program. Its lazy half takes the timers from an entry of their own, `internal/timers`; `port-registrations.ts` is in the start and gets the timer from its caller.

Rejected:

- Captures in each file (`const { setTimeout } = globalThis`): a module may load before `installTimerGlobals` and would have the host's, which do not hold the process.
- A program's `process.nextTick`: Node's modules read the property at the call. With a fake one Node's own `http` stops: `sinon.useFakeTimers()` with no options.

## Consequences

- Every read of a clock is one of three: the machine's (`realm-timers.ts`, or a capture before any program), the program's because Node asks it too, or in a realm that runs no program.
- A dependency's own read counts: SQLite's `now` came from Emscripten's `Date.now()`, so `useMachineClock` gives SQLite another. isomorphic-git and sql.js's scratch files read one and drop it: a clock that throws is heard there.
- A test that fakes the clock of rifty's own code after `installTimerGlobals` takes the kept timers back (`keepTimers(undefined)`).
- Node's modules take `node:timers` as it is at their first `require`: a program that replaces its members before that has the fake ones in `child_process` and `http`. rifty's keep theirs then too.
- A same-realm child sees its parent's fake clock: `backlog/runtime-js/same-realm-child-fake-clock.md`.
- Proof: parity `http/replaced-timers`, `timers/replaced-*`, `console/time-asks-hrtime`; `replaced-clock.spec.ts`; sinon, vitest and supertest in `fake-clocks.spec.ts`.
