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
  write, so none writes across the switch. On failure they run without it. Their chunk is asked for
  as they arrive, beside the runner; apply also downloads and checks its snapshot meanwhile
  (§Across the switch). Fs (root and project) does not wait: it crosses the switch, as the drain
  watchdog below.
- `@riftydev/runtime-js` splits its worker boot (`internal/runtime-worker-boot`, program source
  injected) from the program (`runtime-program.ts`). The generic worker installs both at start, as
  before. The owner imports its pre-ready needs from that subpath: the `./internal` barrel's
  re-exports put every program chunk in an importer's start graph under code splitting.
- `vmEngine: 'quickjs'` (opt-in, ADR-0383): its WASM loads with the install, not before ready.
  User-visible: ready no longer waits for it; the first program does. A failed load stays the
  `vm` call's error (ADR-0142); fs works; `sandbox.restart()` loads it again. Loading it before
  ready would split the child's graph one file more.
- A timer armed before the switch and cleared after it is cleared by the `clearTimeout` current
  when it was armed: the OPFS drain watchdog, a snapshot download's header and body timers. One
  helper, `armTimer` (`@riftydev/vfs/internal`).
- Load failure: `SandboxProgramLoadError` per program (`sandboxErrorKind`: `program-load`), naming
  the reason and `sandbox.restart()`.
  Chromium keeps a failed `import()` for the Worker's life; no retry in place.

## Across the switch

What runs while Node's globals install, and why it is safe:

- Apply's download (`fetchVerifiedDepSnapshot`: fetch, gzip decode, SHA-256, parse; Brotli is the
  HTTP stack's `Content-Encoding`). Fetch is the host's (`fetchHost`: `HOST_FETCH`, or the native
  one before it exists); body read with the native reader; gzip through the native
  `DecompressionStream` (the host's, captured or not yet). `AbortController` is never replaced
  (the abort patch wraps only symbol-carrying listeners). Each header/body timer keeps the
  `clearTimeout` of its own arming (unit fault test). `crypto.subtle` after the switch is the same
  native digest, wrapped to hold the guest loop while pending. Progress `postMessage` carries plain
  data. Its promise is always handled: no unhandled-rejection trap. Writes, flush and the result
  start after the switch.
- Chunks asked for before it (apply's, the installer's, install's claims) evaluate before or after
  it, by timing. Their load-time code reads no host global but `TextEncoder`/`TextDecoder`, which
  the install leaves. The packed consumer checks it on the bytes that ship: one program over those
  chunks and what they import, names resolved by scope, entering every function or class a
  load-time call runs, constructs or is handed, wherever declared (`tools/checks/load-time-reads.mjs`;
  limits in its header). Each op asks for its own chunks in its handler.
- Limit, from this ADR's early ask for a project command's chunk (not this check's): that chunk's
  graph carries third-party load-time probes (semver's and `ignore`'s `typeof process`,
  is-callable's `document`, get-intrinsic's `Proxy`, typed-array helpers' `globalThis`/`global`,
  crc-32's and AMD's `DO_NOT_EXPORT_CRC`/`define`): what they capture depends on timing. The check
  leaves out by name its root and npm's, whose graph lies inside it.
- Not overlapped: the installer's own network (npm-client fetches, unpacks and writes in one
  pass, with its own timers and streams), open's and restore's work. They start after it.

Measured (bench consumer, snapshot route, apply called at ready, fast-4g, before → after): the
snapshot was requested 1.37 s after the call (runner 0.75 s, then the apply chunk 0.58 s), now
0.74 s (the chunk beside the runner). On localhost the runner has landed by then: nothing to
overlap.

## Consequences

- Start set 1656.4 → 548.0 KB min (bench, main 0f1419411); packed toolchain start graph
  1219763 → 478504 B. On a slow link the runner shares the wire with opening: `sent by ready`
  is larger than the start set there.
- Offline or a 503: every program rejects until `sandbox.restart()`; fs, install, snapshot work.
- An install, open or restore asked for right after ready starts once the runner is installed; a
  snapshot apply downloads meanwhile and writes after it. A stalled fetch holds their writes until
  the deadline, as it held opening on main.
- `vmEngine: 'quickjs'`: ready no longer waits for the WASM; the first program does.
- Child graph 12 → 13 files: the owner needs a 54 KB slice (kernel codecs, fs handlers, console)
  of the child's former shared chunk. Any cut that takes the loader out of the start graph does.
- Budget: the toolchain cap measures the start set; start set + runner keep main's cap on all the
  owner loads at boot (1830000/569000 B).
