# ADR 0620: No-COI ready does not wait for what runs a program

Status: Accepted
Date: 2026-12

> TL;DR: the no-COI owner's start set (what ready waits for) holds what opening, fs, install,
> snapshot and restore need. Module loader, Node's globals and builtins, and the child's module
> are fetched from the owner's start, beside opening, installed after opening, behind one promise
> the first program waits on. `startupTimeoutMs` still binds them. A failure is that program's
> error; recovery is `sandbox.restart()`.

## Context

The owner imported everything a Node program needs before `toolchain-ready`: module loader,
acorn, cjs-module-lexer, zlib, web globals with Node's fetch, net/http, every builtin. Opening,
fs, install, apply snapshot and restore use none of it. A prototype with two dynamic boundaries
split the child's graph 12→16 files and failed the speed rule for later children.

Fetching it only after ready failed the speed rule on fast-4g (opening + first program 1.13–1.18
of main): 365 KB gzip in a two-level waterfall after ready, where main overlapped those bytes with
opening's latency-bound work.

Hazards found on the way:

- Runtime modules keep the host's timers at evaluation (`timers.ts`, keepalive drain). They must
  evaluate before any of Node's globals replace them, so no global installs early.
- Guest `clearTimeout(number)` clears only guest ids. A vfs OPFS drain watchdog armed with the
  host's timer before the switch was never cleared: spurious persistence timeout (vfs unit RED).
- Switching globals under a running install/open/snapshot (npm-client timers, streams) is unsafe.

## Decision

- **Start set** = what ready waits for: the owner's static start graph plus anything ready
  awaits. That is the budget (`client-bundle-budget.mjs`) and the bench's `startSet`. Bytes on
  the wire by ready are reported beside it (`sent by ready`, per network): the runner competes for
  the link from the start.
- One dynamic boundary: `workers/no-coi-owner-program.ts`. The owner imports it with
  `no-coi-child-entry.ts` at its start; both evaluate when they land, before any install.
- Install after opening: the page posts `toolchain-program` once `createSandbox` (or a restart) has
  opened; Node's globals install when that and the landing have both happened.
- Deadline: that message carries what is left of `startupTimeoutMs`, counted from the Worker's
  start as the handshake's. Not landed by then (with the selected QuickJS engine) →
  `SandboxProgramLoadError` for every program. No new knob; on main a stall failed the opening at
  the same moment.
- A program op asks for its own chunk (installer, project command) as it starts, beside the
  runner, and awaits it after the runner: on fast-4g a chain after the runner cost the first
  program ~0.4 s. Its failure stays second to the runner's.
- Not at the Worker entry: there the runner shares the link with the owner's start set and fast-4g
  opening lost its gain (0.99 of main against 0.85; first child 1.00 against 0.98).
- One promise (`program`) gates every handler that needs it: run-bin, start-bin, command, eval,
  stdin, registry config. Handlers chain on it in arrival order; no new queue. An fs request
  (the sandbox's or a project's) behind a waiting eval waits on the same promise.
- A program op claims the realm (resident transition) once it has the runner, not while it waits:
  an eval or fs is refused as busy if the realm was owned when it arrived.
- Install, open, apply snapshot and restore wait for the install or its failure before they
  start, so none runs across the switch. On failure they run without it. Fs (root and project)
  does not wait: it crosses the switch, as the drain watchdog below.
- `@riftydev/runtime-js` splits its worker boot (`internal/runtime-worker-boot`, program source
  injected) from the program (`runtime-program.ts`). The generic worker installs both at start, as
  before. The owner imports its pre-ready needs from that subpath: the `./internal` barrel's
  re-exports put every program chunk in an importer's start graph under code splitting.
- `vmEngine: 'quickjs'` (opt-in, ADR-0383): its WASM loads with the install, not before ready.
  User-visible: ready no longer waits for it; the first program does. A failed load stays the
  `vm` call's error (ADR-0142); fs works; `sandbox.restart()` loads it again. Loading it before
  ready would split the child's graph one file more.
- A drain watchdog timer is cleared by the `clearTimeout` current when it was armed.
- Load failure: `SandboxProgramLoadError` per program (`sandboxErrorKind`: `program-load`), naming
  the reason and `sandbox.restart()`.
  Chromium keeps a failed `import()` for the Worker's life; no retry in place.

## Consequences

- Start set 1656.4 → 548.0 KB min (bench, main 0f1419411); packed toolchain start graph
  1219763 → 478504 B. On a slow link the runner shares the wire with opening: `sent by ready`
  is larger than the start set there.
- Offline or a 503: every program rejects until `sandbox.restart()`; fs, install, snapshot work.
- An install, open or snapshot asked for right after ready starts once the runner is installed;
  a stalled fetch holds them until the deadline, as it held opening on main.
- `vmEngine: 'quickjs'`: ready no longer waits for the WASM; the first program does.
- Child graph 12 → 13 files: the owner needs a 54 KB slice (kernel codecs, fs handlers, console)
  of the child's former shared chunk. Any cut that takes the loader out of the start graph does.
- Budget: the toolchain cap measures the start set; start set + runner keep main's cap on all the
  owner loads at boot (1830000/569000 B).
- 2026-12-21 (cut K1, PR #997): of the kernel the start graph imports only
  `@riftydev/kernel/internal/rpc` (handler table, six sync-RPC codecs). The root holds
  `ProcessManager`, `./internal` re-exports Worker stdio; bundlers place code by file, so either put
  them in the start chunk though no process exists before a program. They evaluate with the runner,
  before Node's globals install (above), and install there what nothing reaches between `ready` and
  the runner: `globalProcessManager` and the `process.*` sync handlers (callers: children, which
  only a program spawns); `kernel-hooks.ts`'s `message` guard for a kernel `init` (posted only by
  `spawnKernelWorker`, to its own Worker). Captures still precede Node's globals and guest code:
  `worker-process.ts` the host's `setTimeout`, `worker-stdin.ts` `Uint8Array.prototype.slice` and
  `Reflect.apply`. Stock start set −29.6 KB
  min / −8.4 gzip, same files per stage (bench, packed consumer, workbench `dist/assets`). A host
  loading kernel's `dist` unbundled gets 1–3 files more per entry closure (the new entry splits
  chunks; kernel changelog): accepted, the shipped sandbox is bundled.
- Hazard (same PR): what moves into the runner must not make an error while it evaluates. V8 keeps no
  source positions for lazily compiled code; an error made under a module's top-level frame has it
  re-parse that whole file (`V8.CollectSourcePositions`). `process-manager.ts`'s module-level abort
  reason cost 1.3 ms in the 55 KB start chunk, 22 ms in the 885 KB runner chunk (owner and each
  child), which localhost OPFS `ready` waits for (boot 1.060 of base). The reason is now made at the
  first same-realm end, from io's load-time `primordials` (that end may follow guest code), stack
  fixed text. Traced, owner/child medians: none in kernel code while it evaluates (base 1.30/1.26
  ms); after module evaluation, first end included, 3.19/2.73 ms, base 3.11/2.67. A first end under
  a large guest CommonJS top-level frame re-parses that guest function once (base made its reason
  before guest code). Rows `rpc-handlers-rest.test.ts`,
  `tests/process-ended-reason.test.ts`. Boot head/base, 10 quiet pairs: OPFS 0.992, memory 0.997.
- 2026-12-23 (cut S1, PR #1034): of io the start graph imports `@riftydev/io/internal/primitives`:
  the root's exports less Node's stream stack (`streams/host.ts` and the generated stream core);
  the root re-exports it, same values. The stream stack is fetched with what runs a program, beside
  opening; nothing before a program reads a Node stream. Stock start set −230.3 KB min / −68.0
  gzip, same files per stage; until built −1.6 KB min / +0.9 gzip. Held in the static stage
  (`check:no-coi-start-streams`: also no root import where a closure takes no stream value, else
  io splits into one more file per stage) and on the served graph (set spec, packed proof). The
  generated esbuild runtime keeps the root import (its bytes are install-artifact identity; moving it is a
  ~49.8 MB re-bake): the workbench worker build resolves that one import to primitives, same binding,
  so no realm splits io. Moved with the next identity regeneration (rollup 5, 2026-12-23): the
  runtime imports primitives itself, the resolve is gone.
- 2026-12-23 (cut S2, PR #1039): `internal/primitives` no longer re-exports `nodeBuiltinExports` and the
  `*Absent` groups; the root exports them, same values. Their readers, the module loader and a host's
  builtin list, run with a program. The re-export tied them to the start: in io's `dist` tsup put both
  into the chunk the start set takes (`deferral`, preview protocol, …); from sources it gave them the
  owner's entry. Stock start set −16.7 KB min / −6.4 gzip (the names table), the frontend-build set
  −20.5 / −7.9 (names, absences), `?zlib=none` −23.6 / −8.7; same files per stage; until built
  +4 B min (minifier names) / −66 gzip (install route −60). They make no error while they evaluate (now in the runner's larger chunk: K1's hazard).
  Rows: `check:no-coi-start-streams`, the set spec's owner start graph, the packed proof.
- 2026-12-23 (cut S3, PR #1081): `internal/primitives` re-exports only what runs before a program:
  what the start graph names (`NotImplementedError`, host fetch, guest cpus, page memory), what the
  chunks fetched before one take (`shellCommandExitCode`, host broadcast channel) and
  `buffer-limits.ts`; the root exports events, `Buffer`, primordials and the rest itself, same values.
  Stock start set −81.1 KB min / −26.5 gzip, the frontend-build set −80.4 / −26.2; same files per
  stage; until built +1.9 KB min (same code: collision renames, minifier names) / −0.4 gzip.
  Trade-off: a start graph file can no longer take `Buffer`, `EventEmitter` or primordials from io
  without paying for them before ready (re-export in `primitives.ts`, listed in `NO_COI_START_IO`:
  min +23 / +41 / +9 KB); `check:no-coi-start-io` tells its author so. `buffer-limits.ts` stays
  (+0.7 KB): its probe's engine `RangeError`s, two frames under the module's top level, cost users
  nothing wherever it sits; under an inspector (Playwright rows) the first re-parses that frame's
  file once per realm, here 4.6 KB (§Corrections 2026-12-23). A host bundling the root
  unsplit for `EventEmitter` alone now gets the stream stack's io chunk (42 → 202 KB min).
  Rows: `check:no-coi-start-io`, the set spec's owner start graph, the packed proof.

## Corrections

- 2026-12-23 (cut E1) — §Consequences Hazard (K1): its 22 ms, traced end cost and guest-function
  re-parse were measured under Playwright, which enables the inspector's `Runtime` domain on every
  worker. Only then does V8 take a detailed stack for an error constructed (default 200 frames,
  source positions of each, so the top-level frame's whole file): `isolate.cc`
  `CaptureAndSetErrorStack`, flag set at `Runtime.enable` by `v8-debugger.cc`
  `setMaxCallStackSizeToCapture`; Blink's `v8_initializer.cc` does not set it; Chrome 108 has the
  same gate (its detailed stack is built later, on use; not measured there). Chrome 148, 8 loads
  each, no inspector / Playwright: in a 1.18 MB module an `Error` constructed at the top-level frame
  (base's form) or inside a function it calls re-parses 0 / 8; the COI kernel worker bundled from
  `d09ec74de` 0 / 8. Without an inspector the top-level frame still re-parses for an uncaught throw
  there, formatting `.stack` of an error constructed there and `try { null.x } catch {}` there (8 /
  8), not for a caught `throw new Error()` there (0 / 8). DevTools not measured. The reason stays
  made at the first end: correct, tested, and it keeps its load-time re-parse out of
  Playwright-measured rows; that, not user cost, is its reason. traps `inspector-only-reparse`.
