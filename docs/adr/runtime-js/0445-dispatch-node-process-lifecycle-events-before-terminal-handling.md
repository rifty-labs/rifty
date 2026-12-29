# ADR 0445: Dispatch Node process lifecycle events before terminal handling

Status: Accepted
Date: 2026-09-23

> TL;DR: One dispatch on the realm's active `NodeProcess` delivers uncaught errors and unhandled rejections to Node's listeners before any terminal path runs. A handled error cancels the browser report and the program continues. `exit()` follows Node: `exitCode` starts `undefined`, no argument means `exitCode`, and `'exit'` fires once before the kernel exit request. Natural exit calls the same `exit()`. The drain settles with the process's first exit terminal. A zero-ref drain confirms idleness across one more host task before it settles.

Partially supersedes ADR-0152 §3 (a rejection a process listener handles is
canceled and not recorded; a no-listener rejection's stderr and exit request
run at the trap, the drain records that exit) and partially supersedes
ADR-0152 §1 (the first zero-ref sample no longer settles the drain); corrects
ADR-0157 §1's `exit()` clause (a no-argument call no longer sets `exitCode`;
`'exit'` and the kernel exit request come before the throw). Drain ownership
(ADR-0385) and the loud no-listener default stay.
Evidence: `docs/backlog/runtime-js/reference/process-lifecycle-events-exit-code-evidence.md`.
Independent DEC-2 decision review, 2026-09-25: justified-with-fixes; each
overturned clause is now named here with one verb, and dated notes land in
ADR-0152 §1/§3, ADR-0157 §1 and the README §Corrections rows.

## Context

vitest 4.1.11 builds on Node's process lifecycle (evidence §V): pool workers
install `uncaughtException`/`unhandledRejection` listeners, the main process
exits through `process.exitCode = …; process.exit()` and a `once('exit')` hook
that schedules `setTimeout(() => process.exit(), 1)`, and cac's Startup Error
path sets `exitCode` only while it reads `undefined`. On BASE (evidence §B)
rifty calls no listener except for `nextTick` throws, never emits `'exit'`,
reads `exitCode` as `0`, ignores it in `exit()`, drops a `nextTick` throw with
no listener, exits 1 instead of 7 when a listener throws, and exits 0 when
Chromium dispatches `unhandledrejection` after the drain's first zero-ref
sample. Node v24.16.0 facts: evidence §O1–§O3.

## Decision

1. **One dispatch.** The realm's active `NodeProcess` owns delivery of an
   uncaught error `(err, origin)` and an unhandled rejection `(reason,
   promise)`. Its callers are the existing realm `error` and
   `unhandledrejection` traps, the `nextTick` drain, and the program/eval
   lifecycle's entry catch (origin `uncaughtException` for a CommonJS entry,
   `unhandledRejection` for an ES module entry, as Node reports module
   evaluation). Order, as Node: `uncaughtExceptionMonitor`, then
   `uncaughtException` listeners. A rejection goes to `unhandledRejection`
   listeners `(reason, promise)`; without one, to `uncaughtException` with
   origin `unhandledRejection`, the reason wrapped as Node's
   `UnhandledPromiseRejection` (`ERR_UNHANDLED_REJECTION`, V8's
   side-effect-free reason rendering) unless it has an own `stack`. A
   Node-callback builtin (fs callbacks, zlib convenience, `util.callbackify`)
   runs its callback outside the promise reaction that settled it
   (`runNodeCallback`): a throw is an uncaught exception, not a rejection.
   Mechanism: `builtins/process-lifecycle-events.ts`, reached across bundles
   through a `Symbol.for` slot on the process.
2. **Handled.** The trap calls `preventDefault()`, records nothing and claims
   no eval terminal; the loop keeps draining.
3. **Unhandled.** `exitCode` becomes 1, `'exit'` is emitted (rule 5), then a
   throw takes the existing terminal path unchanged: default Worker report,
   or the eval terminal (ADR-0339/0342): stderr + status 1. A rejection takes
   the eval terminal, else its fatal terminal runs in the trap at once, as
   Node exits inside its handler: stderr, then the kernel exit request with
   `uint8(exitCode ?? 1)` read after the listeners; the drain records that
   exit signal, not the reason, so no task that runs after the trap overrides
   the status and nothing prints twice. An `exit()` that already requested the
   kernel exit (in the fatal `'exit'`, or before the rejection is seen) keeps
   its status and nothing prints. A `nextTick` throw with no listener takes
   this path instead of being dropped: later ticks never run and the error
   reaches the realm `error` trap once, undispatched.
4. **Listener throws.** A throw from an `uncaughtException` listener is fatal
   with status 7, stderr naming it, and no `'exit'` event — never re-dispatched.
   The `RIFTY_PROCESS_EXIT` signal is control flow: never dispatched, and it
   carries its own code out of any listener.
5. **exit().** `exitCode` is `undefined` until assigned; assigning `null` or
   `undefined` resets it, other values keep today's validation. `exit()` with
   an argument assigns it (`exit(undefined)` resets). The first call marks the
   process exiting and emits `'exit'` with `exitCode ?? 0`, then requests the
   kernel exit with `uint8(exitCode ?? 0)` read after the listeners. `exit()`
   inside a listener requests its own code and ends the emission; the control
   port sends one request, so any later call requests nothing more. Every call
   throws the exit signal. An in-process owner reusing one process per
   invocation (no-COI, the Node-hosted execSync substitutes) resets it with
   `resetNodeProcessExit` (`./builtins/process`).
   Corrected 2026-09-25: the drain settles with the active process's first
   terminal (this rule, rule 3, rule 4), not only rule 3's record. The request
   reached only the control port, so an in-process host (no-COI command, runBin)
   drained on and reported 0 for a listener throw, and ran later timers. A
   kernel child's status is unchanged: the drain and the control request carry
   the same first terminal. The no-COI command takes its status from that
   terminal and clears the invocation's timers. It replaces the realm only when
   another live handle (port, pending import/fetch) outlives the terminal.
   runBin ends with rule 6's natural exit. Both end the invocation at every
   terminal, natural exit included (`openNoCoiInvocationScope`,
   `packages/workbench/src/workers/no-coi-invocation-scope.ts`): its timers are
   cleared and its process/stdio listeners retired, so none runs afterwards or
   in the next invocation. runBin still leaves a live non-timer handle running
   (draft `distribution/no-coi-command-unhandled-rejection-exit`).
6. **Natural exit.** A lifecycle owner that sees the loop drain calls `exit()`
   with no argument — the program/eval lifecycle (after the `-p` print) and the
   execSync program branch (after its drain, which now precedes it). Worker
   threads keep their current exit path (map item 8).

   > **Corrected (2026-09-25, ADR-0446):** worker threads no longer keep their
   > exit path: a worker-thread realm drains uncapped, then exits naturally.
   > Every owner's natural exit (program/eval, execSync, worker thread) calls
   > the `NodeProcess` exit the bootstrap captured before user code, never the
   > reassignable `process.exit` property. The Consequences gap "worker-thread
   > natural exit stays with map item 8" is closed; the no-COI in-process
   > command stayed a gap until PR #486 (2026-11-29: `exitNodeProcessNaturally`).

7. **Late rejection.** `awaitDrain` does not settle as drained on the first
   zero-ref sample: it settles only after a following host task confirms zero
   refs and no new rejection, so an `unhandledrejection` task Chromium queued
   behind the first sample reaches rule 1 first. Absorbs the drain race of backlog
   `runtime-js/late-unhandled-rejection-drain`; the already-queued-callback case
   stays there (Consequences).

## Alternatives

- Wrap each callback source (timer, immediate, fs callback, listener) in
  try/catch and emit (PR #349's route): killed — Node's catch set spans every
  callback source plus entry throws (evidence o01–o04, o23–o25); one copy per
  source is sibling drift, and #349 covered timers only.
- A separate handler lifecycle or second drain owner: killed — ADR-0385 keeps
  one foreground drain; delivery needs no new owner (REV-7).
- Late rejection by Node-style tracking (patch `Promise` to see rejections
  synchronously): killed — native async-function rejections and captured
  `then` intrinsics bypass a JS patch (process.ts header limitation).
- Late rejection by a fixed delay: killed — a timing guess, not an order.
- Terminal read at each realm trap and the `nextTick` drain (2026-09-25):
  killed — an `exit()` a guest catches, or an emitter swallows
  (`child_process` owner events), reaches no trap. One read at the drain
  covers every terminal.
- No-listener rejection terminal at the next drain sample (ADR-0152 §3's
  record): killed — a user task in between can call `exit(0)` and send the
  first kernel request, so the program exits 0 after `'exit'` 1 (evidence §F).
- Rethrow it into the default Worker report: killed — the report carries the
  message without the stack and is a parent-side task with no order against a
  later exit request.
- Keep `exitCode` numeric and map `0` to "unset": killed — `exitCode = 0` is a
  real assignment Node distinguishes (`== null` checks, evidence §V).

## Consequences

- Node lifecycle consumers (vitest, cac CLIs) recover from handled errors and
  see the final `'exit'`; unset `exitCode` presents as `undefined`, and
  numeric readers treat it as 0.
- Published `./builtins/process` API: `NodeProcess.exitCode` is
  `number | undefined`; `resetNodeProcessExit(process)` is new. Workbench
  `NodeLifecycleDeps` loses `readExitCode` (natural exit passes no code).
- No-listener errors stay loud: stderr + status 1; a rejection's status is
  final at the trap on every kernel child (program, `.bin`, fork, execSync,
  worker thread). A Node callback queued before Chromium's
  `unhandledrejection` task (same-turn `setTimeout(0)`/`setImmediate`, a timer
  ripe at the same time, an fs callback) still runs before the trap, and its
  `exit(0)` exits 0 where Node exits 1 (evidence §F2). User fork 2026-09-24:
  Out of scope + compat ⚠️; the fence (≥ 2 host-task hops per callback,
  reorders ADR-0085) → backlog `runtime-js/late-unhandled-rejection-drain`.
- Zero-ref drains settle one host task later.
- Explicit gaps (compat rows): `rejectionHandled` is not emitted (`beforeExit` is since
  2026-12-23: `awaitDrain` emits it on a drained loop and drains again if a listener held it); `setUncaughtExceptionCaptureCallback`
  came with ADR-0672; worker-thread
  natural exit stays with map item 8. No-COI in-process hosts (2026-09-25):
  a no-listener throw keeps the realm's default report (the toolchain Worker
  crashes), and a command's eval fatal rejection or a terminal with a live
  non-timer handle replaces the realm (draft
  `distribution/no-coi-command-unhandled-rejection-exit`).


## Corrections

- 2026-10-20 — a current async exit signal cancels browser rejection reporting,
  while the drain retains the original status. Native Node24 async exit(1):
  status1, empty stderr; real stock Vite failed build reproduced the internal
  error leak. Other uncaught errors keep the existing dispatch/fatal behavior.
- 2026-11-18 — rule 3's "existing terminal path" for a no-COI project
  command's no-listener entry/eval throw was the shell's `node: <message>`:
  no stack, a later task's `exit()` set the status, timers ran. It now runs
  the fatal terminal at the entry catch (`terminateFatal`, as a rejection at
  the trap) to the command's stderr, not a guest-patched
  `process.stderr.write` (Node writes fd 2). Node reads the status after its
  report and runs no task between the `'exit'` listeners and the report, so
  `fatal()` first restores `exitCode` as those listeners left it (undoing a
  microtask that ran before the host's catch), then reads it after the
  report (a `stack` getter's write counts); the realm traps run both at once,
  unchanged. Any entry terminal (`exit()` included) clears the invocation's
  timers at once (a 0 ms timer queued ahead of the drain ran). A declared gap
  behind it is named as behind a fatal rejection. Kernel children unchanged.
  Residual (CommonJS entry, `-e`): such a microtask still runs — its output,
  an `exit()` (Node: never). Node: `src/node_errors.cc`
  TriggerUncaughtException @v24.16.0 (`ReportFatalException`, then
  `env->Exit(env->exit_code(kGenericUserError))`); proof
  `tests/no-coi/no-coi-fatal-stderr.spec.ts`, `no-coi-process-exit-status.spec.ts`.
- 2026-11-22 — rule 3's realm-uncaught path: a no-listener error (timer, I/O
  callback) runs the fatal terminal in the trap at once, as a rejection does,
  not the default Worker report; the COI kernel child and the no-COI child
  Worker run it at the entry catch, as the no-COI command does. The terminal
  prints Node's ReportFatalException shape (`builtins/fatal-report.ts`:
  inspected error, user frames, trailer; header: see the corrections below). ADR-0571; carriers `tests/{no-coi,browser-unit}/node-file-parity.spec.ts`.
- 2026-11-22 — fatal report header, by construction (manager contract after
  external review round 1). Node's header is V8's message location. For an
  unhandled rejection it is `Exception::CreateMessage(error)`: the top frame
  of the error's own captured stack — rifty prints it when that frame
  (unfiltered, so no builtin or runtime frame above it) is guest code whose
  coordinates are Node's: a CJS factory (native lines, line-1 columns
  projected) or `-e`. ES module frames are shifted, a builtin top frame names
  V8's own script: none. For a synchronous throw it is the propagating throw
  statement; no frame, CallSite or source records it (creation ≠ throw: a
  kept, rethrown, swallowed or caught-by-runtime error differs, and three
  rule lists failed review), so none is printed. A compile error's is V8's
  parse position: printed where V8's message names the token acorn stops at
  (`Unexpected token 'X'`, or the end of input), else none. Carriers:
  `fatal-header-generator.test.ts` (360 generated programs, a printed header
  equals Node's), `fatal-report.test.ts`.
- 2026-11-22 — correction to the line above (manager decision after external
  review round 2): no header anywhere. Both remaining inferences printed false
  ones — a rejection's source read from the VFS at report time (a file
  rewritten since), the error's frame after its `stack` was read (Node then
  names `node:internal/process/promises`), BOM and frame-like messages
  shifting the caret; acorn's stop token vs V8's message (`foo((a) });`).
  The report is the inspected error, frames and trailer; a compile error's
  stack carries `(rifty parser position: <file>:<line>:<column>)`, named
  rifty's parser, never Node's caret. A header as Node's needs an
  engine-level message location: `backlog/runtime-js/sync-uncaught-header-throw-site-source`.
  Carriers assert none on every row (`NODE_HEADER`); the dispatch origin no
  longer reaches the report. `-e`'s `[eval]` decoration predates this
  decision and is not changed (`backlog/runtime-js/node-eval-header-from-throw-statement`).
- 2026-11-23 — rule 3's realm-uncaught terminal (2026-11-22) runs after the
  `error` dispatch (a microtask), so a global error another listener cancels
  stays nonterminal (ADR-0340); before, it ended the process inside the trap
  (CI on Linux, PR #421; `kernel-process-terminal-drain-real-worker.spec.ts`).
  The child writes Node's report to its own stderr, sequenced after stdout.
- 2026-11-23 — correction (manager decision after external review round 3):
  a CJS compile error is main's again — `ModuleLoadError: Failed to compile
  CJS module <file>: <message>` — not V8's `SyntaxError` with rifty's parser
  position: acorn's position and the wrapper-relative `new Function` message
  both mislead (`backlog/runtime-js/module-compile-error-node-syntax-error`,
  dead ends). The source is still validated alone (nothing runs, ADR-0450).
- 2026-11-23 — rollback (manager decision after external review round 4; the
  browser-process lifecycle is outside the goal, whose target is the isolate):
  the 2026-11-22 rule-3 realm-uncaught terminal and its 2026-11-23 deferral are
  withdrawn, and the COI kernel child / no-COI child Worker entry catch is
  main's again — a global error canceled by any form (`onerror` returning
  true, `Event.prototype.preventDefault.call`) is nonterminal as ADR-0340
  says, by main's code. The runtime's report stays where it owns the fatal
  path: the isolate guest, `NodeProcessExit.fatal` (rejections, the no-COI
  project command's entry throw), the eval terminal. Realm-uncaught and COI
  entry-throw rows are declared (compat process.md "Fatal error stderr bytes").
- 2026-11-23 — round 5 (manager decision, pre-decided rollback): Node's report
  stays in the isolate guest only, behind one switch its entry calls
  (`installNodeFatalReport()`); without it every fatal text on the no-COI SDK
  and the COI Workbench is main's — `NodeProcessExit.fatal`/`listenerThrew`
  (`err.stack`), the eval terminal, the drain's non-Error rejection
  (`new Error(String(x))`), `MODULE_NOT_FOUND`'s printed form, the eval
  projection. Proof: `docs/backlog/runtime-js/reference/pr-421-browser-fatal-matrix.md`.
  Criterion exceptions, named: rifty's own runtime frame lines (their set
  follows the runtime's call path — the main-module claim enters the loader
  below `loader.import`; main prints them only as a leak), and a timer
  callback's frame name (`Timeout.eval [as _onTimeout]` in `-e` code, main
  `eval`, Node `Timeout._onTimeout`) from `Timeout#_onTimeout`, Node's `this`
  — printed in COI `-e` reports and in the no-COI SDK result's `error.stack`
  (9 cells, external review round 6); `throw this` in a timer callback throws
  the `Timeout` (Node's object; main the Worker global).
  Carrier pins read a served runtime location as `<runtime>/packages/<file>`,
  a rifty-side normalization next to the one path normalization.
- 2026-12-07 — an explicit `exit()` in a kernel Worker never returns (#564): after its
  `control:self-exit` it blocks on `KernelProcessSpec.awaitTermination` (`Atomics.wait`,
  set only by the Worker bootstraps) until the kernel's terminal terminates the Worker,
  which needs no later child frame. Was: the exit signal unwound and V8 drained the
  checkpoint, so work queued before `exit()` ran and its output/writes raced the
  teardown (a declared race grew a third outcome). Natural exits and fatals do not
  block: Node runs what an `'exit'` listener queues at a natural exit. Hosts with no
  Worker to end (no-COI realm, isolate) keep the throw. Nor does a realm that has ever created
  a Worker (`hasSpawnedWorker()`, one-way, realm-wide): blocked, it could drop that Worker's
  queued termination notice (ADR-0548); no reset, since no script-visible signal says a
  notice arrived.
- 2026-12-24 — a kernel child's natural exit requests its end after the jobs its `'exit'`
  listeners queued (`exitNodeProcessAfterJobs`). Was: the request went out as the listeners
  returned, the parent cut on it, and an `async` listener lost its output (3 of 68 to 65 of 68
  runs), its files and always its `exitCode` or throw (#966). The wait is two host tasks, as rule 7:
  the first behind the jobs, the second behind an `unhandledrejection` they left; one that came
  starts the wait again (its handler may leave another). What the process's loop would bring
  meanwhile stays out where rifty delivers it: timers, I/O, a thread's or child's events, every frame
  of the parent's but a descendant's kill or signal. A task the browser delivers itself is not held (compat ⚠️). The parent is
  unchanged. No-COI hosts end the same way since the same day (a project command, a child, `runBin`,
  `startBin` before it listens); `exitNodeProcessNaturally` is gone.
- 2026-12-24 — §5: a no-COI command's terminal closes its ports and binds in place; beside a pending
  import/fetch or an open request its status and files stand and the realm is replaced after the
  command (ADR-0418, same date).
- 2026-12-26 — Node's report on every host (manager decision; withdraws the
  2026-11-22 "no header anywhere" and the 2026-11-23 rollback and round 5).
  - **One formatter, no switch.** `formatFatalReport` prints the place, Node's
    `inspect` of the error, hint and trailer; the browser hosts' own texts are gone.
  - **The place is V8's, never guessed.** Program code a host calls (`callNoting`:
    a module body, a callback) runs as a listener of a private `EventTarget`; its throw makes
    the realm's `error` event, which carries V8's message location, then goes on as
    before. `reportError(reason)` gives a rejection's. Chromium puts an error's
    creation place there when one script makes and throws it. Then the place is printed
    (acorn, the text that ran) only at a `throw` that place stands on, or one whose operand
    made the error there, or for the engine's own error at the place itself; the last two only in a
    file with no `throw` of a value from before and no `yield`. Rejected 2026-12-27: finding the one
    `throw` that could have thrown it; each review round found another wrong line.
    Unproven → no place. Two own frames per call: with them a
    `require` level has as many as Node's, so `Error.stackTraceLimit` cuts alike.
  - **Rule 3.** A no-listener error of the realm ends the process here and now on every
    host: report, `'exit'`, status. The realm's own `error` listeners are asked first, with an
    event they may cancel in any form (its flag is read after the dispatch): ADR-0340 stands.
    A realm with no process of ours keeps the browser's report.
  - **rifty's frames** are `node:internal/rifty:<line>:<col>` in `err.stack` and call
    sites on every host: Node has `node:internal/…` there, a program never sees a bundle's or
    `blob:` address. The report drops them.
  - **Isolate.** isolated-vm gives no place: printed only for an ES module entry's error, whose
    creation place Node prints (its raw call site). Rewriting every `throw` to
    record it was declined (columns shift, every program pays):
    `backlog/runtime-js/isolate-fatal-report-header`.
- 2026-12-27 — a fatal ends a kernel process as `exit()` does: report, frame, seal, park (above). Was:
  it unwound, and what the program had queued raced the parent's `terminate()`: a microtask printed or
  not from run to run, always under a busy parent. Not parked: a thread, whose parent
  hears `'error'` once the thread ended. Hosts that cannot park unwind as before.
- 2026-12-28 — an `EventTarget` listener's error, an `async` one's rejection too, is thrown on from
  `process.nextTick`, as `lib/internal/event_target.js` does: what dispatched goes on, and its later
  `uncaughtException` listener hears it. Was: answered inside `dispatchEvent`, the end asked for while
  the program ran on, so its next output raced the parent's `terminate()` (#1952). rifty's own listeners on
  ports and channels stand for C++ (`ownTarget`; `check:own-listeners`): what a signal handler or a
  socket's listener throws there is answered at once.
- 2026-12-29 — a file that does not compile throws V8's `SyntaxError` again (undoes the 2026-11-23 rollback). What misled
  then has a source now: the words come from V8 reading the file as the body it is, left open to the end of the text
  (`openBodyError`), a module's with `import` and `export` blanked (`check-syntax.ts`); the place from acorn's stop and V8's
  own rule for each message (`vm/context-syntax.ts`, made for `vm`, #1394). Nothing of the file runs. Measured on 9,000
  mutations of real files: compat process.md "Fatal error stderr bytes". A text rifty's parser alone refuses, or V8
  refuses only as rifty rewrote it, is `NotImplementedError('module-loader.syntax')`: no fault of the program's is claimed.
  All of it is read on the first such file (`node-options.js`, ADR-0640), `node --check`'s part too.
