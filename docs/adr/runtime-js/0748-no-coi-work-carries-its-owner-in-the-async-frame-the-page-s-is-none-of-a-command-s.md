# ADR 0748: No-COI work carries its owner in the async frame; the page's is none of a command's

Status: Accepted
Date: 2026-12-31

> TL;DR: The ADR-0636 frame carries an owner key; on no-COI frames are on from the Worker's start and the
> embedder's code runs as the page's, whose timers, immediates and server holds no command waits for or ends.

## Context

No-COI runs the embedder's code (`runtime.eval`) and every project command in one realm (ADR-0418 §5). What a
command waits for and what its end or Stop cuts was told by "who is active" or by an epoch taken at its
start: a request to the page's server during a command held the command (a streamed answer: for ever), its
timers were the command's, and Stop replaced the Worker with the page's server in it (B12). In Node the page
is another process. The frame already reaches what the page schedules (ADR-0636 §4), after its own `await`
too once `runtime.eval`'s text is rewritten.

## Decision

1. **Owner = a key of the ADR-0636 frame**, not a cell of its own (`io/util/async-owner.ts`): a symbol no
   program names, one per realm (realm record). `runOwnedBy(owner, fn)` copies the frame's stores;
   `currentOwner()` reads it. One owner now: the page (`pageOwner`), around `runtime.evaluate` in the no-COI
   program (`no-coi-program-core.ts`). `runtime.eval`'s text gets `Function`'s rewrite (ADR-0636 §3).
2. **No-COI with a toolchain: frames on from the program's install**, before any program (amends ADR-0636 §5,
   Corrections 2026-12-31). The page and every program pay, `AsyncLocalStorage` read or not. Measured (paired
   runs, `main` against frames-on only, order alternating): Chromium 148 no-COI lane, Express 4.21.2, 1000
   requests through `/preview/`, n=8 pairs at load1 4.6–8.1 on 8 cores: program CPU 385 → 392 ms, **+2.1 %**
   (pairs −2.7…+8.5 %), wall +1.4 %; start `node -e 0` 6.8 → 6.6 ms, `node -e "require('express')"`
   38.5 → 39.0 ms. Node 24, per call, frames off → on: `then` +0.10 µs (134 → 235 ms / 1e6), `queueMicrotask`
   +0.22 µs (30 → 253 ms / 1e6, ×8), `await`, timers, `fs` within ±6 %. At a program's end
   `captureAsyncContext` puts back what it put over the wrappers (a slot locked: the Worker goes), after an
   eval too; its path that takes the wrappers off (frames on at a program's first read) no no-COI program
   reaches now.
3. **No owner in the frame = unknown = as before**: the running command's. **A command is no key in the frame
   until B18**: by this rule the outcome is the same. What that leaves the command's: all work without the
   page's frame, the command's own and the page's (Consequences); an ended command's work, attributed to the
   command running then (B18 decides it).
4. **The page's** — a timer, interval or immediate armed in its frame: its own scope (`timers.ts`, `page`),
   holding no process, untouched by a process's end or exit. A server hold (`LoopHandle`, `holdLoop`) made in
   its frame, or for a request from another realm to a server it listens on (`markPageServer` at `listen()`,
   `cross-realm/loopback.ts`): none of a program's — not in `portsHoldLoop`, `handleNames`
   (`getActiveResourcesInfo`), `openHandles`. A request a program of this realm asks (`askedHere`) holds the
   program whoever serves it: that hold is its client socket's, as Node's.

## Class-kill sweep (fault-classes.md)

Axis "whose work is this", no-COI. Mechanisms in the repo and what this does to them:

| Mechanism | Now (reason; the PR that ends it) |
|---|---|
| `captureTimerBoundary` / `clearTimersSince` / `timerOwner`, `scope.boundary` (`timers.ts`) | stays: the rule for unknown and command work; the page's timers left its scope. Goes with the command's key and end (B18) |
| `openProgramNet`'s `before` snapshot (`builtins.ts`) | stays: unknown servers and holds of before a program (a server the page opens without its frame). Page holds no longer reach it. Goes with creation frames and holds by owner (`no-coi-page-owner-rest`) |
| `isActiveProcessExiting` in timers, immediates (`timers.ts`, `timers-poll.ts`) | stays for non-page scopes; a page scope is exempt. Goes with the command's end (B18) |
| `captureAsyncContext`, frames on at the start (wrappers' undo per program) | changed: puts back what a program put over the wrappers. Reached: no-COI project commands and `runBin` (`captureNodeProcessGlobals`/`-Identity`, its only callers); COI kernel children, in-process `node -e`, the isolate host never call it |
| `captureAsyncContext`, frames off at the start (takes the wrappers off) and `evals` | **dead**: no shipped path starts a program with frames off and calls it (no-COI turns them on at install); held by `node-process-globals.test.ts` "AsyncLocalStorage of …". Left to review |
| `portRegistrationOwner` / `bindPortRegistrationOwner` (resident bin's port, by loader-local module) | not merged: an owner around `runNodeEntry` reaches no ES module entry's top level (the loader awaits first; probed: CommonJS yes, ES module none), so Vite's `listen()` would lose it. Merge when the frame is entered around the guest's evaluation (B18) |
| `assertGuestAlive` / `isGuestDead`, `guestDied` (ADR-0651) | untouched: realm-wide death (B18 rebases on the owner's end) |
| `captureEventEmitterListenerScope`, `process` listeners | untouched (B13: by owner at `on`) |
| `sameRealmCallbacks`, `readActiveNodeProcess` in callbacks | untouched: frame-less work, children |

No second cell, no table of ended owners beside `guestDied`, no registry of servers beside `registrations`.

## Consequences

- B12: the page's server answers under its timers (at once, after `await`, in request events; `setInterval`,
  `res.setTimeout`) and its own timers hold no command; its end and Stop leave them, the Worker stays
  (`no-coi-stop.spec.ts` against Node, `no-coi-page-beside.fault.test.ts`).
- `AsyncLocalStorage` keeps its store after an `await` in `runtime.eval`'s text, and in what it schedules.
- (-) Frames in `runtime.eval` text with a suspension: columns of the rewritten text (as `eval`/`Function`).
- (-) On no-COI with a toolchain `Promise.prototype.then`, `queueMicrotask` and the rest are wrapped from the
  start, before only after a first `AsyncLocalStorage`. The engine's slots (`then`, `resolve`, `reject`, `all`,
  `race`, `any`, `try`, async generator methods) are a `Proxy` of the engine's function: its name, length and
  `[native code]` (`no-coi-shared-realm.spec.ts` `als-none`); everywhere, COI too, once frames are on.
- (-) Unknown stays B12: page work the frame does not reach, and holds kept by other counters
  (`backlog/runtime-js/no-coi-page-owner-rest`; compat process.md "The page's work beside a no-COI command").
- Follow-ups: B18 (an ended owner's work; replaces the boundary, `isActiveProcessExiting`, the resident owner),
  B13 (`process` listeners by owner), creation frames for `MessagePort`, web streams, `WebSocket`.
