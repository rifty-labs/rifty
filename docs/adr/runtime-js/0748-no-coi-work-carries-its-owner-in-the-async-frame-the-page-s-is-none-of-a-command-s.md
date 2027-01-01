# ADR 0748: No-COI work carries its owner in the async frame; the page's is none of a command's

Status: Accepted
Date: 2026-12-31

> TL;DR: The ADR-0636 frame carries an owner key; on no-COI frames are on from the page's first `runtime.eval`,
> which runs as the page's: no command waits for its timers, immediates, requests and server holds, and no
> command's end cuts or refuses them.

## Context

No-COI runs the embedder's code (`runtime.eval`) and every project command in one realm (ADR-0418 §5). What a
command waits for and what its end or Stop cuts was told by "who is active" or by an epoch taken at its
start: a request to the page's server during a command held the command (a streamed answer: for ever), its
timers were the command's, and Stop replaced the Worker with the page's server in it (B12). In Node the page
is another process. The frame already reaches what the page schedules (ADR-0636 §4), after its own `await`
too once `runtime.eval`'s text is rewritten.

## Decision

1. **Owner = a key of the ADR-0636 frame**, not a cell of its own (`io/util/async-owner.ts`): a symbol no program
   names, one per realm (realm record). An owner is its own frame, with no store in it: `runInFrame(owner, …)` runs
   as it, `currentOwner()` reads it. Owners: the page (`pageOwner`), around `runtime.evaluate`
   (`no-coi-program-core.ts`), and a command (item 3). `runtime.eval`'s text gets `Function`'s rewrite (ADR-0636 §3).
2. **Frames on from the page's first `runtime.evaluate`** (amends ADR-0636 §5, Corrections 2026-12-31), with
   Node's frame class, so an `AsyncResource` keeps its owner too. Before it there is no work of the page to tell
   apart: a command of a sandbox whose embedder never calls `runtime.eval` runs as without this ADR. The one
   caller is `sandbox.runtime.eval` (`packages/rifty/src/sandbox.ts`), so the embedder's own code; the
   Playground calls it nowhere and runs isolated. From then on the page and every later command pay (§Cost) until
   the Worker is replaced.
3. **Three kinds of work at a command's end.** The command's dies with it. The page's goes on and holds no command.
   **Of no known owner** (an engine callback no frame reaches: a `MessagePort`'s, some of a web stream's) is given to
   neither: it holds the command and is cut with it, as before, and if it was cut while a connection to the page's
   server begun beside that command is still open, the Worker is replaced, as before: it may have been that answer's,
   which would else never end, in silence. The second condition is the one the Worker went by before owners; each
   frame that reaches one callback more only narrows the unknown.
   **A command that ends of itself beside such an answer** had no such end before: the answer held it. So its end
   spares unknown work that runs at once and holds nothing open (a tick, a turn of io, an immediate), which may be a
   write of that answer: an answer piped through web streams is whole, the Worker stays
   (`no-coi-page-cuts.spec.ts`). What could run later than that end (a timer that holds nothing, a port, a child)
   goes with it: no work of a command outlives it. The one place louder than before: an answer carried on by an
   `unref`'d timer or child in no frame costs the Worker, where the command waited for it. Declined: to spare those too and cut
   them as the answer closes. An answer that never closes (SSE) would leave a dead command's timer running beside the
   commands after it.
   **A command has a key, as a label for this and nothing else** (`no-coi-invocation-scope.ts` `runCommandEntry`; only with frames on, so beside no
   page there is none): it tells the command's cut work from the unknown. What work of a command that has ended does
   when it is resumed is B18's, unchanged here. It reaches ES modules by the program's loader, which evaluates them
   after awaits of its own (`esm-job-evaluation.ts` `owned`), and `'exit'` and `'beforeExit'` listeners (`enterProgram`).
4. **The page's** — a timer, interval or immediate armed in its frame: its own scope (`timers.ts`, `page`),
   holding no process, untouched by a process's end or exit. A server hold (`LoopHandle`, `holdLoop`) made in
   its frame, or for a request from another realm to a server it listens on (`markPageServer` at `listen()`,
   `cross-realm/loopback.ts`): none of a program's — not in `portsHoldLoop`, `handleNames`
   (`getActiveResourcesInfo`), `openHandles`. A request a program of this realm asks (`askedHere`) holds the
   program whoever serves it: that hold is its client socket's, as Node's.
5. **One question at a program's end: does it take this work** (`endTakes(frame)`). Whoever refuses, drops or closes
   something because the realm's program ends asks it. The page's is taken by no command's end, and its requests
   (`fs`, `zlib`, `crypto`, `dns`, its `fetch`) hold none (`pageWork()`). `check:end-cuts` lists each bare read of the
   ending state, each step of the end sequence and how often each file asks; a new one fails until it asks or is listed.
   What Node runs in no async context keeps its owner (`bareFrame`). Asked only once a process is ending, so a
   tick pays nothing for it. Readers: table below.
6. **Beside a resident bin the page is no process apart** (`adoptPage`): its evals are part of the bin's process
   (`packages/rifty/README.md`), and the Worker ends with that process, so what they began, before the bin too, holds it.
7. Timers of the page and of the realm are numbered by one count: `clearTimeout(number)` of a timer long fired is nobody
   else's.

## Cost

**Who pays: a session without isolation whose embedder calls `sandbox.runtime.eval`** (`packages/rifty/src/sandbox.ts:491`;
the one sender of the Worker's `eval` message, over `packages/runtime-js/src/host.ts:546`): the page and the
commands beside it, from that call on. No other caller in the repository's packages and apps: the Playground refuses
to start without isolation (`apps/playground/src/boot.ts`) and sends none, nor do the preview, its bridge or HMR.
Before that call frames are off and the slots the engine's (`no-coi-first-eval.fault.test.ts`, in the node lane).

What the code adds, by reading (no timing); lines as of this change:

| Where | Frames off: every program, isolated or not | Frames on, a command beside the page | Frames on, the page's |
|---|---|---|---|
| `then` (`async-context.ts:573` `chain`, `:553` `reaction`) | – | an object, a closure for each reaction, `inFrame` of its result; a `WeakMap` write if it fails | the same |
| `Promise.resolve`, `reject`, `all`, `race`, `any`, `try` (`:624`, `:638`) | – | a wrapper's call, `inFrame` or `rejectedHere` | the same |
| `await` (`:207` `Operand`) | – | `inFrame` of the operand | the same |
| `queueMicrotask`, `fs` callbacks, ticks and turns of rifty's own (`:653`, `:523` `bindFrame`; `deferral.ts:78`, `fs-callback.ts:47`, `timers.ts:712`) | – | a closure, `runInFrame` | the same |
| a pool request's entry (`fs-io-submitted.ts` `submitIo`) | a `WeakMap` write | the same | the same |
| a timer, its clear, an immediate, a pool request (`timers.ts:499` `armedHere`, at `:516`, `:519`, `:522`, `:660`, `:674`) | a `null` check | a `Map.get` | a `Map.get` |
| a server's hold (`port-registrations.ts:109` `hold`) | a `null` check | a `Map.get` | a `Map.get`, a `WeakSet` write |
| a request a program asks here (`port-registrations.ts:105` `askedHere`) | a `WeakSet` write | the same, a `Map.get` | a `Map.get` |
| a turn of the loop (`port-registrations.ts:180` `portsHoldLoop`) | a `WeakSet.has` for each hold | the same | – |
| a tick (`next-tick.ts:122`), a deferral | – | – | – ; a `Map.get` only while a process is ending |
| a frame of a pipe (`pipe.ts:171` `#deliver`) | one more `inFrame` | the same | the same |
| a program's start and end (`async-owner.ts:70`, `net/src/builtins.ts:206`) | – | an owner (a `Map`), two walks of the open connections | – |
| an ES module's body (`esm-job-evaluation.ts:429` `owned`) | a `null` check | `runInFrame` | – |
| `runtime.eval`'s text (`repl/eval.ts:13`) | parsed by acorn: it is `async` itself | – | the same |

There is no path of its own for an empty frame in `chain` and `bindFrame`: `chain` clears the frame behind a reaction
and notes whose a rejection is, with a frame or without; `bindFrame` has no such need, not done
(`backlog/perf/no-coi-eval-session-frames`).

The series below were taken with frames on from the install, a command's server and no `runtime.eval`: that case pays
nothing now, and the session that does was not measured.

**The cost is not measured on this machine closer than ±20 %: the +10 % bound (Express CPU) is neither
confirmed nor refuted.** Shared 8-core host, load1 4–62 from other work; Chromium 148, no-COI lane, Express
4.21.2, `node serve.cjs`, 1000 requests through `/preview/` after 100 of warm-up, paired runs against `main`
with the order alternating (probe spec and raw data kept outside the repo, B12 evidence).

The stand's server is a command's (`node serve.cjs`): no owner is in its frames, in the PR as on step 1. The
PR's own case, the embedder's page serving from `runtime.eval` (its every request, timer and reaction in the
page's frame), is not measured.

Measures, and why none is good enough:

| Measure | Why it fails |
|---|---|
| `process.cpuUsage()` in the program | in a browser it sums the wall time of busy turns (`io/util/cpu-time.ts`): it grows with contention, code unchanged |
| cgroup CPU of the run (browser, dev server, runner) | `main` against itself: 2787–5825 ms in one session |
| owner Worker thread CPU (Chromium trace, outermost `toplevel` tasks' `tdur`) | control `main`/`main` (two checkouts, 4 pairs) −16…+20 % |
| V8 profile busy time | samples waits too (a sync XHR of `require`); control −44…+109 % |
| instructions (`perf`) | not available: `perf_event_paranoid` 4 |

Series, branch against `main` (medians; all pairs where given):

| Series | Measure | Result |
|---|---|---|
| step 1 (frames on only), 8 pairs, load1 4.6–8.1 | `cpuUsage` | +2.1 % (−2.7…+8.5); wall +1.4 %; start `node -e 0` 6.8 → 6.6 ms, `require('express')` 38.5 → 39.0 ms |
| final, 6 pairs, load1 < 8 at each start | `cpuUsage` | −7.6 %; pairs 1–2 +184 %, +178 % (start slower too): not reproduced in 20 runs; no direct proof the machine is to blame |
| blocks: branch ×10, `main` ×10, branch ×10 (fresh checkouts) | cgroup | 2947 / 3290 / 2818 ms; slowest branch run ×1.22 its median; `main`'s series at load1 ~21, the branch's ~13 |
| final, 6 pairs | cgroup | +35 % (+8, +14, +54, +56, +41, +30) |
| S1 (frames on only) / F−P (no `Proxy`) / F, 5 pairs each | cgroup | −20 % (worst +43) / +1 % (+34) / −7 % (+97) |
| F, 6 pairs (m3) | Worker CPU | +46 % (+40, −24, +15, +59, +60, +53); S1 −10 % (−23…+22); start `node -e 0` +25 %, `require('express')` +13 % |
| F, 2 pairs (m4) | Worker CPU | −2 % (+10, −13); F−P +5 %, `main` with the server in `AsyncLocalStorage.run` +7 % (to +68), F without the page's owner +5 % (to +53) |

- Node 24, per call, frames off → on (q2, quiet): `then` +0.10 µs (134 → 235 ms / 1e6), `queueMicrotask`
  +0.22 µs (30 → 253 ms / 1e6, ×8); `await`, timers, `fs` ±6 %. Each run at `CPUQuota=50 %`, n=15: frames always
  against none `then` +81 %, Express (`dispatchToPort`) +13 % with overlapping IQRs; `Proxy` against plain
  wrappers −7…+6 %.
- Profile, one pair (F, `main`), two DedicatedWorker threads in the trace: the owner's, where Express runs, busy
  433 against 417 ms (+3.7 %); a second, not the owner's, 84 against 67 ms (what it does not looked at); both
  517 against 484 ms (+6.7 %), as the "owner Worker thread" series above sum them. One pair says nothing of the
  cost. The same top functions; all `then`/`Proxy`/`apply`/`bindFrame` frames ≈2.5 ms: the profile gives no
  reason to change the `Proxy`.
- What F does beyond step 1 at every turn or request: (1) a copy of the holds at each `portsHoldLoop`,
  `handleNames`, `openHandles` — called by `awaitDrain` at every turn — removed in this PR (the set is walked
  as on `main`); (2) `currentOwner()` in `armedHere()` at each timer and immediate; (3) `pageWork()` at each hold;
  (4) the `Proxy` trap at a JS call of `then`, `resolve` and the rest: gone with it.
- The `Proxy` over the engine's slots that the series F measure is gone: it kept `[native code]` for programs
  beside no page, and those have the engine's own slots now.

## Class-kill sweep (fault-classes.md)

Axis "whose work is this", no-COI. Mechanisms in the repo and what this does to them:

| Mechanism | Now (reason; the PR that ends it) |
|---|---|
| `captureTimerBoundary` / `clearTimersSince` / `timerOwner`, `scope.boundary` (`timers.ts`) | stays: cuts unknown and command work; the page's timers left its scope. Goes with the command's end (B18) |
| `openProgramNet`'s `before` snapshot (`builtins.ts`) | stays: unknown servers and holds of before a program (a server the page opens without its frame). Page holds no longer reach it, nor a server its `listen()` opens beside a command (`serverFrames`). Goes with creation frames (`no-coi-page-owner-rest`) |
| `isActiveProcessExiting`, `process._exiting` and the other readers of a process's end | translated or named below. Command work: as before. Goes with the command's end (B18) |
| `captureAsyncContext` and its `evals` | untouched, each branch reached: a command before the page's first eval that reads `AsyncLocalStorage` (the wrappers come off at its end), and one during which that eval comes (`evals`: they stay); one after it (they stay) |
| `portRegistrationOwner` / `bindPortRegistrationOwner` (resident bin's port, by loader-local module) | not merged: an owner around `runNodeEntry` reaches no ES module entry's top level (the loader awaits first; probed: CommonJS yes, ES module none), so Vite's `listen()` would lose it. The loader now enters a program's frame around its modules (item 3): it can merge; B18 |
| `assertGuestAlive` / `isGuestDead`, `guestDied` (ADR-0651) | untouched: realm-wide death (B18 rebases on the owner's end) |
| `captureEventEmitterListenerScope`, `process` listeners | untouched (B13: by owner at `on`) |
| `sameRealmCallbacks`, `readActiveNodeProcess` in callbacks | untouched: frame-less work, children |

Who asks whether a process is ending, or holds it, and for whose work:

| Reader | Should ask | Now |
|---|---|---|
| `process.nextTick`: its queue and its drain (`next-tick.ts`) | the work's owner | translated |
| io deferrals, streams' ticks (`tickRefused`, `loopStopped`: `deferral.ts`) | the work's owner | translated |
| timers, immediates (`timers.ts`) | the owner that armed them | by scope: a host turn has no frame |
| requests of Node's pool: `fs`, `zlib`, `crypto`, `dns` (`queueRequestTurn`, `queueIoCompletion`, `fs-io-submitted.ts`) | the asker | translated: turn, hold, the join at the end |
| posted turns (`timers-poll.ts`: `fs.watch`; UDP has none in a browser, `dgram.Socket.bind` is a declared gap) | the owner at the queueing | translated (`no-coi-page-events.spec.ts`) |
| messages of an upgraded socket (`http/server.ts` `serveUpgrades`) | the server's owner | translated |
| `endSockets` (`registerSocketEnd`), path servers (`closePaths`), ports and claims (`endNet`) | the socket's, the server's owner | translated |
| `fs.watch`, `fs.watchFile`: one poll a process | the watcher's owner | translated |
| the network's hold (`holdHostIo`, `holdNetwork`) | the asker | translated |
| a page's request to a server of the realm (`askedHere`, `http/client-request.ts` `#dispatch`) | the asker | not: sent after an `await` of rifty's own, without the client's frame; the next PR of this line (`no-coi-page-owner-rest`) |
| `commandHttpEnd`: the end of `npm`'s own requests | the asker | translated |
| ports that hold the loop, at the end (`closeHeldPorts`, `message-port-ref.ts`) | whoever gave the port its listener | translated |
| `MessagePort` listeners, stream transfer (`message-port-sync.ts`, `web-stream-transfer.ts`) | the port's owner | unknown, item 3: no frame in a message's event (creation frames) |
| `child_process` (`childFrames`), `worker_threads` | whoever started it | translated |
| `assertGuestAlive`, `isGuestDead`, `guestDied` | nobody's: the Worker goes | untouched |
| `readNodeProcessTerminal` in the drain and error traps, `liveAfterExit` | the command | right as it is |

No second cell, no table of ended owners beside `guestDied`, no registry of servers beside `registrations`.

## Consequences

- B12: the page's server answers under its timers (at once, after `await`, in request events; `setInterval`,
  `setImmediate`, `res.setTimeout`), ticks, streams, files and an outward `fetch`, and its own work holds no
  command; a command's end and Stop leave it, no answer is lost, the Worker stays (`no-coi-stop.spec.ts` against
  Node, `no-coi-page-answers.spec.ts`: 50 commands beside each, `no-coi-page-beside.fault.test.ts`).
- `AsyncLocalStorage` keeps its store after an `await` in `runtime.eval`'s text, and in what it schedules.
- (-) Frames in `runtime.eval` text with a suspension: columns of the rewritten text (as `eval`/`Function`).
- (-) A command after the page's first `runtime.eval` runs with frames on, so it has what ADR-0636 gives a program
  that reads `AsyncLocalStorage`, and no more of it (`no-coi-page-answers.spec.ts`): an error through `Promise.all`,
  `any`, `race`, `allSettled` loses `at async Promise.all (index 0)` and the frames above; stacks of promise
  reactions and microtasks end in frames of rifty's; `return(thenable)` of an async generator goes on a job
  earlier; `Promise.resolve` and a reaction read a `then` getter twice; the slots' text is rifty's, not `[native code]`.
- (-) Unknown work holds a command and, cut beside an open answer of the page, costs the Worker, as before (item 3;
  `no-coi-unknown-work.fault.test.ts`; of a command that ends of itself: `no-coi-own-end.fault.test.ts`); so do holds kept by other counters (`backlog/runtime-js/no-coi-page-owner-rest`;
  compat process.md "The page's work beside a no-COI command"). A command whose own unknown work is cut so costs it too.
- (-) In the page's own code `process.getActiveResourcesInfo()` names none of its timers, immediates or `fs` requests:
  it tells what holds the process, and they hold none.
- Follow-ups: B18 (an ended owner's work; replaces the boundary, `isActiveProcessExiting`, the resident owner),
  B13 (`process` listeners by owner), creation frames for `MessagePort`, web streams, `WebSocket`.
