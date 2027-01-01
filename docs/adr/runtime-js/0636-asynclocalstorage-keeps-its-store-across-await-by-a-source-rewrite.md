# ADR 0636: AsyncLocalStorage keeps its store across await by a source rewrite

Status: Accepted
Date: 2026-12-23

> TL;DR: The module loader saves and restores one realm-wide context frame around every suspension of guest code; `AsyncLocalStorage` and `AsyncResource` are Node's own source over that frame.

## Context

Node 24 keeps the store in V8's continuation-preserved embedder data: V8 captures it with each
promise reaction and each suspended function. Chromium exposes neither that nor `AsyncContext`
(148, also with `--js-async-context`). rifty's hand-written class kept the store for synchronous code
only: after the first real suspension a program read `undefined` or another request's store, with no
error. Inquirer did not run at all; OpenTelemetry, request-scoped loggers and framework servers gave
wrong answers.

A patched `Promise.prototype.then` cannot fix it: `await` of a native promise calls no JavaScript.

## Decision

1. **The frame.** `@riftydev/io` `util/async-context.ts` holds the realm's one cell; `cell.c` is the
   current frame (`null`: none).
2. **The rewrite.** The loader wraps each `await`, `for await`, `await using`, async generator
   `yield`, async `return` and the `catch`/`finally` after a suspension (forms:
   `module-loader/async-context-rewrite.ts`). Insertions only: no line moves, no promise job is added (one is, for an `await using b = null`
   after another in its block).
   It runs for every module, whether or not anything uses `node:async_hooks`: a module loaded before
   the first `AsyncLocalStorage` must keep its caller's store too.
   Between jobs the cell is empty: a function that has resumed runs in a job of its own and clears
   the frame at its next suspension, on return and on throw; `run`/`enterWith` in a run nothing
   carries end with that run. So code rifty does not carry reads `undefined`, never the store of the
   request before it (parity `async_hooks/isolation`).
   A frame kept for later is given by a call rifty sees, never "the last one known": table below.
   Node's stream, events and readline sources get the same rewrite when they are generated
   (`tools/publishing/async-context.mjs`): they await too, and call the program after it.
3. **Text compiled at run time** is rewritten when it runs: `Function` constructors, `eval(…)` and
   `(0, eval)(…)` written in a module, `node -e`, `node:vm` in this context. That text has no loader
   scope, so the cell is one hidden global, `ª` (longer when the source holds that letter), there
   before any program runs: no-COI replaces a Worker whose program leaves a slot that cannot go.
4. **Everything else that schedules** (timers, immediates, `nextTick`, I/O completions, `deferral.ts`)
   keeps the frame of the call that scheduled it; an HTTP client request, a child process and a `Worker`
   keep their creator's, and a request queued by an agent gets its socket there (Node's
   `QueuedRequest`).
5. **Paid for by its users.** `Promise.prototype.then`, `Promise.resolve`, `queueMicrotask` and the
   async generator methods are wrapped at the first read of `async_hooks.AsyncLocalStorage`, a getter
   as in Node. Where programs run one after another in one realm (no-COI) the wrappers end with the program, and
   these slots are again what they were at its start (`captureAsyncContext`; Corrections, 2026-12-27); after one
   that is locked the Worker is replaced, and a wrapper locked in place serves the rest of the shell line. Two programs never overlap there: a pipeline's stages run one after another,
   `&` is refused, `xargs` runs one, an npm script runs inside its line or in a child Worker. What an ended program
   still has pending in the browser (`crypto.subtle`, `Atomics.waitAsync`) runs on beside the next
   (`backlog/runtime-js/no-coi-ended-run-native-timer-continuation`). Code of `runtime.eval` lives
   beside programs, so after an eval the wrappers stay on for the realm's life.
6. **Node's own classes.** `AsyncLocalStorage`, `AsyncContextFrame` and `AsyncResource` are Node's
   text in the generated `node:events` set (ADR-0580), over an `async_context_frame` binding that
   reads and writes the cell.
7. **What a program sees stays the source's.** `Function.prototype.toString` strips the insertions.
   They are `new …(X).ª` and getters, not calls and assignments: V8 names an anonymous function after
   the text around it, and those would take the name away or join it. An awaited value stays V8's
   `(intermediate value)` in its messages (`?.ª`); where V8 names the member all the same (`for…of`, a
   spread, an array pattern, a call or a tag of the value itself) the stack hook puts the message back before anything
   formats the error.
   `applyEdits` records where columns moved; the realm's stack hook (ADR-0581) hands out call sites
   with the source's columns, to the default format and to a guest `prepareStackTrace`. This also
   ends the moved columns of ADR-0594's site marker.
   A template module's analysis, computed with the template (ADR-0572 Corrections), carries both: the
   insertions and, through `applyEdits` over them, the columns (`template-async-context.test.ts`).

## Who gives the frame

| Kept in | Given by | Resumed or called in a way rifty does not see |
|---|---|---|
| a function suspended at an `await`, `for await`, `await using` | itself, at the suspension | none: only the engine resumes it |
| an async generator suspended at a `yield` (requests may share it) | who resumes it: the caller of `next`/`throw`/`return`; the generator itself for a call queued behind another, as in V8, and when the yielded promise rejects | no store: a method taken off the prototype before the first read of `AsyncLocalStorage` (its caller has none after the call either); the `then` of a lazy value in a queued `return()` |
| a promise callback, `queueMicrotask`, `nextTick`, `setImmediate`, an I/O completion | the call that registered it, in that call's own record | no store. A `then` before the first read of `AsyncLocalStorage` |
| a timer | `setTimeout`/`setInterval`; `refresh()` of one that has fired, as in Node | none: rifty runs it |
| an HTTP client request and its socket | the creator of the request the socket carries now, whoever ends it; a `destroy(error)`'s `'error'`: its caller, as in Node | none |
| an HTTP server's request | `listen()`, as in Node; the connection's end: nobody, as in Node | an upgrade's events and its socket's data, `'drain'` and a write callback after a full buffer: no store |
| a server's `'close'` | the last exchange to end, or the caller of `close()` when no connection is open; nobody while one is: an answer being written or just given, an upgraded socket, one of a raw `net.Server` | none |
| a child process, a `Worker`, a zlib stream, an `fs.watch` watcher | the call that made it, whoever writes to it; watchers share one poll, not a frame | none |
| a signal's listeners | the call that added the first one under its name, whoever sends it, as in Node | none |
| an uncaught error: `uncaughtException`, its monitor, a capture callback, the report, a fatal's `'exit'` | the innermost callback rifty called that the error left (`runInFrame`): its report runs in that frame (`runReport`), nothing else does. A callback run for a caller that may catch (Node's `runInAsyncScope`: a queued request given its socket) is that caller's throw. Forgotten when the error is caught, the next callback starts or the job ends (2026-12-27) | a program that made a domain: no store. A callback that called `enterWith` itself: what it entered, where Node takes that back first (`queueMicrotask`, an `http` response) |
| an unhandled rejection: `unhandledRejection`, and what follows it (2026-12-27) | the promise, for those of `then`, `reject`, `all`, `race`, `any`, `try`, `fs.promises`; an async function's own nothing can name before its caller, so its body is in a `catch` that notes the frame by the reason and throws on. A reason has one frame and a count of rejections nobody took. A rejection somebody took lowers the count, once over the job that made it: who resumes before waited for another promise. At 0 the note goes, so an error passed on starts anew; another frame before that, and the reason has none from then on. Told before the function goes on: in a `catch` around a `try` with a `finally` or a pattern, and around a `for await` body | a promise an async function returns after a suspension (§Alternatives), a `reject` the program holds (`new Promise`, `withResolvers`), a primitive an async function threw, a throw in its parameters, the isolate host (V8 there hands out a copy of the reason, no promise), a promise resolved with itself, a program that made a domain, any async function's once one left unrewritten ran: no store. One error object that several stores fail with: mostly no store, for that object from then on; it may be the other's (§Alternatives). A promise the engine waits for itself (`Array.fromAsync`, `disposeAsync()`, an async generator's `return()`): that promise's store |
| `process.stdin` | nobody: made before the program (Node: the first access) | no store |
| `MessagePort`, web stream callbacks | nobody | no store |
| `run`/`enterWith` in a run nothing carries | the run itself; a microtask of its own ends it | microtasks queued there before it read that run's own store |

A form of the source where no insertion fits (`for (await using a = x;;)`; a body no block can hold)
leaves the whole function unrewritten: no store after its `await`, as before this ADR. What it catches
or throws on is not seen either, so its call ends the notes by reason until the program ends: no store,
never another's. None in 3 480 files with `async` of Next, Sentry, undici, OpenTelemetry, drizzle-kit,
Vitest and others (2026-12-28). `await using a = x, b = y`, what esbuild 0.28 `--minify --target=esnext`
makes of two, becomes a declaration each.

## Alternatives

- Rewrite only after `node:async_hooks` loads: modules loaded earlier lose the store in silence, and
  a server's framework loads before its tracer as often as after.
- Hook promises without a rewrite through a `constructor` getter that `await` reads: it misses
  `await 5` and changes the order of promise jobs.
- Restore in a second reaction on the awaited promise: no insertion after the `await`, but V8 follows
  only a promise with one reaction, so the `at async` frames go.
- Compile async functions to generators: moves lines, changes `toString`, stacks and job order.
- Wait for native `AsyncContext`: no date, and a silent wrong answer until then.
- For an unhandled rejection, never another's store (2026-12-27). Declared instead: where several stores
  fail with one error object, the handler may read another of them (random programs that share one: 0.1–0.4 %
  of the told rejections where the program calls `reject` itself, else 7 in 600 000 programs,
  0.04 % where a function returns a promise after a suspension); with a new
  error for each failure, none, but where the engine waits for another store's promise by itself.
  rifty sees that a rejection was taken, not whose promise it was; and two stores
  of one reason are also what a new error passed out of a nested `als.run` looks like. So both rules lose
  the store of new errors, the common case:
  - a second store for a reason, and it has none for good: read through, not built. Every error that leaves a
    nested `run`, as under a tracer, would have none;
  - only what is taken in the job right after counts as taken: built, dropped. New errors lost the store in
    7 % of 30 000 random programs, and shared ones still read another's.
- The store of a promise an async function returns after a suspension: built twice, dropped (2026-12-28).
  Such a function may return its own promise, which Node rejects (`Chaining cycle detected`), so the engine
  must get it as it is, not a `then` of rifty's. Known by the job in which the engine calls `then` of it, it
  read right in 100 000 random programs; but for the function's own promise the engine makes no call, and
  another run's `finally` or `Promise.all` in that job, whose functions look like the engine's, lost its store
  or read this one's.

## Consequences

- (+) Inquirer, OpenTelemetry and a request store in Express run as in Node (COI and no-COI).
- (+) 600 seeded random programs read the store Node reads at every step (parity
  `async_hooks/random-programs`).
- (-) Every program pays for the rewrite, with or without `node:async_hooks`. Without it, main and this
  side by side, CPU of a warm process, median of the pairs (95 %): `pipeline` of a 16 MB file +1.8 %
  (−0.5…+4.6), of 4 MB in 1 KB chunks −1.6 % (−2.8…0); an empty `for await` over a `Readable` +14 % (+6…+21), 22 ns an object. In
  batches of tens of milliseconds, both versions in turn on one core, client and server in one process:
  a Fastify reply +4.6 % (+3.5…+6.2), an Express one +2.4 % (+0.5…+4.3), a bare call and `await` +36 %
  (+34…+39; 55 → about 75 ns). No one part holds it: Fastify without
  the wrappers of callbacks while no store exists −1.1 % (−2.6…+0.9), without the rewrite −1.3 %
  (−4.1…+0.8). With a store, alternating runs: `pipeline` +4 %, Express +0.5 %, the empty
  `for await` +53 %. Loading a package again in a warm process, CPU: typescript 920 → 934 ms,
  undici 86 → 91, fastify 29 → 36, express and Inquirer no difference. Gzip, over `main` with #1040:
  generic client 481 384 → 491 804 B, start set and runner 548 708 → 558 681 B.
- (-) Noting an async function's rejection (2026-12-27; Node 24, best of 75 runs of 20 000): without a
  store no difference for a call that returns, +0.1 µs for one that throws; with one `await` none,
  `return promise` +30 ns, after an `await` none, a throw +0.45 µs. Text +0.6 %
  (Next 16.5.3 `dist/server` + 24 KB, undici + 1.6 KB), its compilation no difference.
- (-) DevTools set to pause on uncaught exceptions stops at the end of the async function that threw, not
  at its `throw`: the note's `catch` throws on. A breakpoint, pause on caught exceptions, stacks and
  source maps are as before it.
- (-) Async recursion overflows a third earlier (Chromium Worker: 4 550 → 3 010 calls of a bare
  `return await f()`). It must reject only where the program awaits it, so the operand overflows before
  its helper can (`room`: V8 checks the stack for a function's whole frame at its entry), and the
  helpers are compiled at load: a first call takes 40 KB of stack (parity `async_hooks/stack-overflow`).
- (-) A synchronous recursion that overflows, with an async function called and not awaited at each
  level, can leave a rejection nobody handles though that function catches its own errors: the overflow
  hits an insertion outside its `try`. Chromium, overflows of 40 with one: 1–10, unrewritten 0; for a
  callback without a `try` 40, unrewritten 9 (`await save(n)`) or 0 (`await null`).
- (-) `Object.getOwnPropertyNames(globalThis)` shows `ª`.
- (-) `Error.prepareStackTrace` is ADR-0450's accessor in every program with an `await`: a hook reads
  back as a wrapper. V8's `CallSite.prototype` is frozen, so columns cannot be corrected without one.
- (-) `error.message` of the forms named in 7, read before `error.stack`, is not Node's.
- (-) Frames in `eval`/`Function` text with a suspension have the rewritten text's column: V8 gives
  such a script no name to find its column table by.
- (-) A promise callback registered before the first read of `AsyncLocalStorage` keeps no frame.
- (-) The remainder is silent, not loud: rifty cannot tell a lost frame from an empty one. Compat
  `modules.md` `AsyncLocalStorage` lists it; `backlog/runtime-js/async-local-storage-await-context`
  owns it.
- Guard: parity `async_hooks/*`, `http/async-local-storage*`; unit `async-context-rewrite.test.ts`; opt-in
  `integration/async-context-rewrite` (random programs and test262, with and without the rewrite);
  Chromium `e2e/async-local-storage`, `no-coi/no-coi-async-local-storage`.

## Corrections

- 2026-12-27 — §5: before, the first `AsyncLocalStorage` of a no-COI program cost its Worker: the wrapper of
  `queueMicrotask`, no own name of the global then, was a slot that could not go. Since ADR-0703 §4 it can, so the
  Worker stays and the wrappers are taken off. Measured in Chromium 148, a program after one with a store against the same
  in a realm without: left on, `then` +60 %, `for await` over an async generator +65 %, `await` +20–40 %; taken off, `then`
  the same, `await` +7 %, the generator loop +24 % (13 ns a step). `no-coi-shared-realm.spec.ts`.
- 2026-12-31 — §5: no-COI with a toolchain wraps from the program's install, before any program, not at the first
  `AsyncLocalStorage`; the page and every program pay: `then` +0.10 µs, `queueMicrotask` +0.22 µs a call (Node);
  Express in Chromium not measured closer than ±20 %, the +10 % bound neither confirmed nor refuted (ADR-0748
  §Cost). At a program's end `captureAsyncContext` puts back what it put over the wrappers, after an eval too.
  §3: `runtime.eval`'s text is rewritten too. ADR-0748.
