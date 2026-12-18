# ADR 0620: The no-COI owner fetches what runs a program after ready

Status: Accepted
Date: 2026-12

> TL;DR: the no-COI owner's start graph holds what opening, fs, install, snapshot and restore
> need; module loader, Node's globals and builtins, and the child's module load right after
> ready, behind one promise the first program waits on. A failed fetch is that program's error;
> recovery is `sandbox.restart()`.

## Context

The owner imported everything a Node program needs before `toolchain-ready`: module loader,
acorn, cjs-module-lexer, zlib, web globals with Node's fetch, net/http, every builtin. Opening,
fs, install, apply snapshot and restore use none of it. A prototype with two dynamic boundaries
split the child's graph 12→16 files and failed the speed rule for later children.

Hazards found on the way:

- Runtime modules keep the host's timers at evaluation (`timers.ts`, keepalive drain). They must
  evaluate before any of Node's globals replace them, so no global installs early.
- Guest `clearTimeout(number)` clears only guest ids. A vfs OPFS drain watchdog armed with the
  host's timer before the switch was never cleared: spurious persistence timeout (vfs unit RED).
- Switching globals under a running install/open/snapshot (npm-client timers, streams) is unsafe.

## Decision

- One dynamic boundary: `workers/no-coi-owner-program.ts`. The page posts `toolchain-program` right
  after ready; the owner imports it with `no-coi-child-entry.ts`, both evaluated before install.
- One promise (`program`) gates every handler that needs it: run-bin, start-bin, command, eval,
  stdin, registry config. Handlers chain on it in arrival order; no new queue (existing mechanism).
  An fs request behind a waiting eval waits on the same promise.
- Node's globals install as soon as it lands. Every other toolchain operation (install, open,
  apply snapshot, project fs, restore) waits for it to land or fail before it starts, so none runs
  across the switch and an eval during an install runs, as on main. On failure they run without.
- `@riftydev/runtime-js` splits its worker boot (`internal/runtime-worker-boot`, program source
  injected) from the program (`runtime-program.ts`). The generic worker installs both at start, as
  before. The owner imports its pre-ready needs from that subpath: the `./internal` barrel's
  re-exports put every program chunk in an importer's start graph under code splitting.
- The selected `vm` engine (QuickJS, opt-in, ADR-0383) loads with the program, not before ready:
  its hook comes with `node:vm`'s registration. The first program waits for its WASM; a failed
  preload stays the `vm` call's error (ADR-0142). Loading it before ready would split the child's
  graph one file more.
- A drain watchdog timer is cleared by the `clearTimeout` current when it was armed.
- Fetch failure: `SandboxProgramLoadError` per program, naming the browser's reason and
  `sandbox.restart()`. Chromium keeps a failed `import()` for the Worker's life; no retry in place.

## Consequences

- Before ready 1656.4 → 548.0 KB min, worker 1586.3 → 477.8 KB (bench, main 0f1419411); packed
  toolchain start graph 1219763 → 478504 B. The rest (packed: 1113492 B) loads after ready.
- Offline (or a 503) after ready: every program rejects until `sandbox.restart()`; fs, install,
  snapshot keep working. A stalled fetch has no deadline, like other first-use chunks.
- An install, open or snapshot asked for right after ready starts once the runner lands (it was
  before ready on main); a stalled fetch stalls them, as it stalled opening on main.
- `vmEngine: 'quickjs'`: ready no longer waits for the WASM; the first program does.
- Child graph 12 → 13 files: the owner needs a 54 KB slice (kernel codecs, fs handlers, console)
  of the child's former shared chunk. Any cut that takes the loader out of the start graph does.
- Budget: the toolchain cap measures the start graph; after-ready bytes reported beside it.
