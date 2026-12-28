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
3. What Node takes from the program stays the program's: `fetch` (undici) reads the global timers, `console.time` the program's `process.hrtime`. `Date.now` and `performance.now` of rifty's own readings are captured on load.
4. biome's `noRestrictedGlobals` refuses the bare names in `net`, `io` and the builtins. `globalThis.setTimeout` says that the global is meant; a comment beside it says why.
5. `port-registrations.ts` is in a page's bundle and gets the timer from its caller.

Rejected:

- Captures in each file (`const { setTimeout } = globalThis`): a module may load before `installTimerGlobals` and would have the host's, which do not hold the process.
- A program's `process.nextTick`: Node's modules read the property at the call. With a fake one Node's own `http` stops: `sinon.useFakeTimers()` with no options.

## Consequences

- A test that fakes the clock of rifty's own code after `installTimerGlobals` takes the kept timers back (`keepTimers(undefined)`).
- Proof: parity `http/replaced-timers`, `timers/replaced-readings`; `replaced-clock.spec.ts`; sinon, vitest and supertest in `fake-clocks.spec.ts`.
