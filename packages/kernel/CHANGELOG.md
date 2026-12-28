# Changelog

## [Unreleased]

- A child's own channels are made by the browser's `MessageChannel`, taken as the module loads: a program's replacement of the global is not asked, and rifty's ports are not counted as the program's.
- `ProcessIO.onSignal(undefined)` takes the listener back, and a second argument names the one signal it takes: Ctrl-C no longer waits for a process that listens to nothing.
- `KernelStdioInputReader.file()`: whether what a process read from fd 0 is a file's, answered while its holder, a parent busy in synchronous code, is not. A child's handled `process.stdin` listener exception does not wait for that parent.
- `ps` and `pgrep` list a process by the title its program sets; workbench sets npm's.
- A program no longer sees the kernel's channels (`__riftyKernelSyncCall`, `__riftyProcessSpec__`, …) on `globalThis` (ADR-0675).
- **Behaviour change:** a process's `command` in the table is its whole command line (`node server.js --port 3000`), 128 KiB of it at most, as procps reads it, and `ps` prints Linux's name of it: `MainThread` for Node 24, npm's title, 15 characters at most.
- `ps --ppid <pid>` and `--no-headers` list a process's children, status 1 when there are none (`tree-kill`). `formatProcessSnapshot(args, () => rows)` resolves `{stdout, code}`; its first call loads it. `SpawnOptions.childrenOutlive`: a signal ends such a process alone.
- The time a synchronous file call waits is `system` in `process.cpuUsage()`; any other call's wait is in neither field (ADR-0681).
- `ProcessManager.signal(pid, signal, true)`: the signal goes to each descendant too, from any realm.
- A realm notes when it last `terminate()`d a Worker it made (`noteWorkerEnd`, `lastWorkerEnd` in `@riftydev/kernel/internal`): Chromium drops the termination notice of a Worker terminated just before its creator ends, and keeps the creator thread until reload (ADR-0548).
- A callback the event loop delivers is Node's turn where the realm has `scheduler.postTask`: its `process.nextTick` callbacks run when it returns, before its promise jobs.
- Child stdin: `KernelStdioInputReader.ready()` says what a read would find and moves nothing, asked through `WorkerInputSource.ready?()` of a shared source; one without it is a loud `NotImplementedError`. `SyncRpcClient.ask` waits a bounded time for a busy realm.
- A Worker gets the project's table of ports, and its ports are free as its program ends or it is terminated. Past 4095 processes and threads at one time a start fails with `EAGAIN`. (ADR-0671)
- `ProcessHandle.signalTree(signal)` gives a signal to a process and each of its descendants, every one with its own listener or default action; a process with no listener is dead at once (its program, timers, IPC and threads stop, a `sh` drops the rest of its line) and leaves the table after the descendants that caught it (ADR-0651).
- A process ends by the first signal it died of: a later one (`Ctrl-\` after Ctrl-C, `child.kill()` in the parent's listener) does not change its status and does not end its children.
- A process that listens for the signal hears it before any child is seen to end of it: a supervisor does not take that end for a crash and restart.
### Changed

- COI: a read of the pipe to a `node` child's stdin takes every write that is there, up to its length, as read(2) does; before, one write a read. 12,000 small writes to a child take about 30 % less time. Not yet through `sh`: its input still goes one write a read.
- `SpawnOptions.replace`: `spawnWorker` puts the Worker in the place, and under the pid, of the process that starts it, as `execve` does; the Workbench shell's `node x.js &` uses it, so `$!` is the program's `process.pid`.
- A `spawn` child that a signal ends while it waits in `execSync` runs no further: its program went on until its own children had ended, up to 1 s.
### Added

- `ProcessManager.watchCallerSize(caller, listener)`: the terminal size of a Worker blocked on its ring, for the process it waits for.
- `@riftydev/kernel/internal`: `borrowWorkerInput(caller)` lends such a Worker's stdin to that process.

### Removed

- `ProcessManager.spawnInheritedWorker`. A synchronous child is an ordinary Worker process of the realm that answers the caller.
- A Worker child's IPC channel ends before its stdout and stderr: a listener of a pipe's `'end'` sees `connected` false, as in Node.
### Changed

- COI: a `spawn` child's Worker is created, served and ended by the realm that answers its parent's requests, as a `worker_threads` Worker's is (ADR-0666). It starts, reads its stdin and files and takes a signal while its parent is blocked, frees what it held (a SQLite lock) when it ends, and none outlives its parent: before, a parent that killed a child or exited with it could keep both Workers until the page closed. `process.exit()` returns to nothing queued in a process that has children too.
- One `ProcessManager` per realm, `globalProcessManager`, now stated: it answers the process calls of all the realm's Workers, a process's signal to itself among them. A program under a second one reaches the first one's process of the same pid.

### Removed

- `hasSpawnedWorker`, `markRealmExiting`, `SpawnWorkerResult.release()`, the `cascade` field of `control:kill-tree`: no realm but the host ends a Worker.
- A hosted `worker_threads` Worker writes its process's stdout and stderr through the realm that serves it, behind what the process has already written. New on `KernelProcessStdioPorts`: `processOutput`.
- A `'data'` listener of a child's output that throws no longer stops the output behind it, nor a thread that waits for its write: the error is the reader's own uncaught one.
- A `worker_threads` Worker is created, served and ended by the realm that serves its creator (ADR-0647), so it runs while its creator waits in `Atomics.wait`, and ending a process leaves none of a terminal program's thread Workers behind. New on `KernelProcessSpec`: `hostWorker`, `hostControl`.
- The events of a `Worker` and a child process keep the `AsyncLocalStorage` store they were started in.
- Worker startup carries the page's memory reading beside its heap limit (ADR-0639).
- The pid of a child still starting is free once its parent has ended: `ProcessManager.signal(pid, null)`, and so `process.kill(pid, 0)`, answer `'ESRCH'`. Before, without cross-origin isolation, the reservation stayed until the outermost process above that parent, below the program, ended, and the answer was `'ok'`.
- `ProcessManager.signal(pid, signal | null)` is kill(2) over the process table: `'ok'`, `'ESRCH'` or `'EPERM'`; a listener takes the signal, else its default action applies (ADR-0634). `ProcessHandle.signal` and `ProcessIO.onSignal` are its two ends; `kill` stays the hard end of a process and its descendants.
- `ProcessManager.startPidsAt(now)`: pids count from the clock, so a later session on the same stored project reuses no number of an earlier one, under 10 process starts a second on average and a clock not set back (ADR-0634).
- `SpawnOptions.hostOwned`: a process the host runs for itself; a guest's signal to it is `'EPERM'`.
- `WorkerSpawnSpec.vfsMirrors`: a realm's spawns carry the VFS metadata mirrors set once by `inheritVfsMirrors` (internal entry, ADR-0628).
- A spawned Worker inherits its parent realm's guest CPU cap (ADR-0629).
- `@riftydev/kernel/internal/rpc` (repo seam, no public promise): the realm's sync RPC handler table (`getKernelHandlers`) and the six frame codecs, without `ProcessManager` or Worker stdio. In `dist/` it reaches neither: `child-output` and `worker-stdin-writer` now share a chunk of their own with `./internal` and the root, apart from the handler table's. A host loading `dist` unbundled requests more files per entry's static closure (base → head): `index.js` 8 → 10, `./internal` 7 → 9, `worker-entry.js` 7 → 8; runtime-js `worker.js` 79 → 82, `index.js` 75 → 78; workbench `index.js` 48 → 50; the no-COI owner's start (`no-coi-toolchain-owner`) 36 → 34. Bundled consumers request the same files.
- The abort reason of an ended same-realm process (`io.signal.reason` of `ProcessManager.spawn`) is made at the first end, not while the module evaluates: an error made then had V8 re-parse the whole file it sits in (~20 ms for the no-COI program's chunk) only while an inspector has `Runtime` enabled (measured under Playwright); with none attached it does not (ADR-0620 2026-12-23). Same object for every end, `Error` named `AbortError`, same message; its `stack` is the line `AbortError: This operation was aborted`, without the module-load frames it had. Made from io's load-time intrinsics (`primordials`): a guest's replaced `Error` or `Object.assign`, or a locked `Error.prototype`, does not stop the end from aborting.
- A terminal's cooked `^D` answers one read of a child's stdin with EOF; the next read asks the terminal again (Node: `0`, then the next line), where it ended the input for good.
- A Worker child's pull stdin can read a source (a terminal) on the child's own read demand: `WorkerProcessHandle.attachStdin(source, fail)` returns a detach; one source read in flight, at most the reader's length, withdrawn when the reader stops (`unwant`), exits or is detached. A blocked spawnSync parent shows no demand.
- `control:tty-mode` carries a process's terminal mode events, `raw`: `true`/`false` (its `setRawMode`), `'start'` (Node saves the mode at its start), `'reset'` (with `pid` only: that descendant ended restoring its start mode); an optional `pid` marks a frame relayed from that descendant (ADR-0619 amendment). `TtyMode` is `boolean | 'start' | 'reset'`; `TtyModeListener` is `(mode: TtyMode, pid?: number)`.
- Process-control frame `control:tty-mode {raw}` and `WorkerProcessHandle.onTtyMode(listener)`: a child's `setRawMode` reaches its parent (ADR-0619).
- The code that starts kernel Workers (SharedArrayBuffer ring, stdio drain, sync dispatcher) comes with `setKernelWorkerUrl(url)` instead of with `ProcessManager`. A worker that never calls it does not ship that code (ADR-0617).
- **Breaking:** loading `@riftydev/kernel` in a Worker no longer installs the kernel Worker bootstrap. A kernel worker entry imports `@riftydev/kernel/worker-entry`, the documented entry. Without it a process of that Worker now ends with status 1 and an error naming the import.
- Allow the dispatcher to service only selected relay methods during a synchronous wait.
- Expose dispatcher attachment lifetime to release resources on Worker exit.
- A parent that keeps a same-realm child's handle no longer keeps the ended child's program, wasm memory included.
- Send worker stdin EOF on destruction and close child output pipes after stream completion callbacks.
- A finished leaf process created directly by its guest caller now parks after closing its ports, so Chromium can retire it without stranding a caller that exits in the child's `close` handler (#825). Logical close does not wait for thread retirement (ADR-0548).
- Allow a blocked physical Worker to lend its ordered outputs and bounded input to a child through `ProcessManager.spawnInheritedWorker`.
- Worker startup carries the browser page’s heap limit, when available, through nested spawns.
- Worker entry: the process spec carries `sealOutput`. The runtime calls it at an explicit `exit()` to seal the child's output before the parent cuts it.
- A Worker's uncaught error delivers committed output before its diagnostic, including after a descendant timeout warning or when the last chunk has already scheduled the exit.
- First SIGKILL and escalation preserve committed stdout and stderr in order. A stop requested during descendant settlement takes effect when that barrier opens. Only an outstanding wait can warn on timeout. Owner retirement also stops a stranded first cut. The first accepted status stands. A released nested Worker can finish an admitted write until physical termination.
- A child process stdin write of a view crosses its port as exactly its bytes (structured clone of a view copied its whole `ArrayBuffer` — with the Buffer pool, the parent's other small Buffers); the no-COI child transport likewise.
- A Worker released while its realm's process exits and the exit is then called off (a throwing `'exit'` listener, a canceled fatal report) is no longer terminated if an ancestor kill ended the realm meanwhile; the call-off ends each released Worker again instead of terminating it. ADR-0548 Correction 2026-12-09.
- A Worker a process ends once its exit has begun (`exit()`, natural, fatal), e.g. `terminate()` in an `'exit'` listener as rolldown's WASI binding ≥ 1.3.4 does at every `vite build` exit, is released to its realm's end instead of terminated: Chromium dropped its termination notice and kept the process's realm alive (Vite 8.4.1: 15 of 52 builds). An exit called off (a throwing `'exit'` listener) terminates what it released. New `markRealmExiting` (realm-wide: both kernel copies of a production realm read it). ADR-0548 Correction 2026-12-09.
- `ProcessHandle` worker IPC `send(message, transfer?)` and `SpawnWorkerSpec.transfer`: objects moved with the message / with the spawn's init message (a sender's buffer detached, a port into the child), for `worker_threads` `transferList`.
- Fix: a Worker process handle's `send()` closed its control port when cloning the message failed (it read the clone's `DataCloneError` as a closed peer): later messages were lost, and a child that wrote output afterwards never exited (its order witnesses travel that port). The clone's error now throws from `send()`, the port open; `resize`, `controlKill`, `kill('SIGUSR2')` and `disconnect` drop the same catch (a closed peer never throws, HTML). The control seal's wait for a parent-closed port (`controlClosed`) is gone with it.
- The control seal and the exit message post through the `postMessage` bound at bootstrap, so guest code that replaced it later sees neither (#657 known limit).
- Fix: a Worker's control frames posted before its exit (a thread's `'message'`, its `'error'`) were dropped when the Worker's exit message arrived before the control port delivered them: the terminal closed the port with the frames queued (#649: worker_threads lost the thread's `'error'`, 10 of 40 runs beside load). The child's finalizer now seals the control port before its exit message, and the terminal drains to that seal. A control port the parent closed (an uncloneable `send`) releases that wait.
- Child control frame `ipc:error`: a child's fatal error for its parent's runtime, emitted as the process handle's `'ipc:error'` (worker_threads `'error'`, #565).
- `KernelProcessSpec.awaitTermination` (worker bootstrap only): blocks the Worker after its `control:self-exit` until the parent terminates it; fault rows: a self-exit as the last frame is terminated after a late output drain, a failed output cut, or an accepted signal.
- `hasSpawnedWorker()`: one-way (non-configurable), realm-wide latch (a `globalThis` key every kernel bundle copy in the realm shares), set when this realm creates a Worker, read with no guest-replaceable intrinsic (isolate-host `exit-differential` swap rows); a latched realm must not block in `exit()` (ADR-0548 notice drop). No reset: no script-visible signal says a notice arrived.
- A child's stdin queues a copy of a writer's chunk (it held a `slice`, now a view: a writer reusing its Buffer after the write's callback changed the queued bytes).
- Manifest `repository`, `homepage` and `bugs` name `rifty-labs/rifty` (the repository moved there on 2026-12-06); npm provenance compares `repository` with the publishing repository.
- The fatal status hook's result is checked as an integer 0..255 without `Number.isInteger` (a guest's replacement no longer decides it).
- An entry's uncaught throw ends with the status its `'exit'` listeners left (`exitCode ?? 1`, Node's fatal), read through `setKernelFatalStatusHook` (runtime-js installs it); was always 1 (`process.exitCode = 5` in an `'exit'` listener, or a read-only `process._exiting` before `exit(3)`: Node 5 / 3). Browser-unit `owner-node-process-lifecycle` rows `exiting-read-only-exit`, `fatal-exit-listener-exit-code` (PR #486).
- Process teardown clears handle and stdio listeners with `retireEventEmitterListeners` (silent, as before) now that `node:events` is Node's and `removeAllListeners` emits `'removeListener'` (ADR-0580).
- An ancestor kill marks `control:kill-tree` with `cascade`; the ending realm releases its nested Workers (`SpawnWorkerResult.release()`) so Chromium cannot drop their termination notice and retain the realm (ADR-0548). Frame codec moved to `process-control-frame.ts`.
- Optional pull stdin (ADR-0542): bounded physical input, existing SAB reads, readiness-only ports; EOF/teardown settle pending operations.
- Expose common RPC dispatch and reuse process federation for host-managed no-COI Workers (ADR-0539).

- Check native `Atomics.waitAsync` at the ring wrapper; preserve TypeError when unavailable and bind the ES2022 guard to the actual call.

### Added

- **SyncRpc v5 binary requests (ADR-0366).** One claimed ring now carries
  exact JSON or binary request frames through `KernelSyncApi.call` /
  `callBinary`; dispatcher registrations optionally decode binary application
  payloads before the same semantic handler.

- **SyncRpc v4 (ADR-0365).** The atomic kernel/runtime-js peer contract admits
  the owner-FS binary size + first-chunk reply used by single-hop small-file
  reads; v3 peers fail through the existing `EPROTOVERSION` guard.

- **One federated Worker process tree (ADR-0326).** The owner-root
  `ProcessManager` owns recursive PID/PPID state over the trusted SAB chain;
  fork JSON IPC, worker-thread messages, and private lifecycle control stay
  separate while subtree and peer-death teardown settle once.

### Removed

- **Retire URL-entry capability ports (ADR-0371).** Remove the public
  `WorkerEntryDescriptor.capabilityPorts`, `KernelEntryCapabilityPorts`, and
  `consumeKernelEntryCapabilityPorts()` surface with its N=1 esbuild consumer;
  clone-safe bootstrap metadata remains the sole higher-runtime entry carrier.

### Fixed

- Packed kernel declarations carry their Worker-entry target shape without
  requiring a host consumer to add the WebWorker ambient library.

- `SIGKILL` now physically terminates a Worker before abandoning stranded
  output, so forced thread teardown cannot wait on a dead peer's stdio seal.

- SabRing treats a host wait wake only as a prompt to re-check reply readiness.
  Sync and async callers retain one monotonic timeout budget, so an early
  browser wake cannot abandon the responder's later reply and wedge Watchpack.
- Real-Worker SabRing and SyncRpc conformance observes exact admission and
  publication phases before consuming. Host scheduling is bounded only by the
  owning lifecycle, so a correct race cannot masquerade as a protocol timeout.
- Pre-entry hooks may return readiness which the worker lifecycle awaits before
  guest code; rejection stays loud and reaps even a serve worker (ADR-0351).
- **Manager PID kill is idempotent during settlement (ADR-0347).** Public
  `ProcessManager.kill(pid)` now acknowledges an existing local or forwarded
  target already terminating without sending control twice. Missing and
  physically refused targets remain `false`; direct `ProcessHandle.kill()`
  remains a one-shot admission boolean.

- An otherwise unhandled child Worker error now cancels browser default
  propagation even when the browser queued it before physical termination. The
  guarded boundary stays attached for the terminated Worker's lifetime; raw
  diagnostics and ordinary exit 1 mapping remain visible once, while an
  already-admitted terminal outcome stays authoritative.
- Managed Worker crashes now stay owned by their child process boundary. The
  kernel still publishes child stderr plus one failure exit, but cancels the
  browser default that otherwise rethrew the same error into every supervisor.

- A Worker whose federated commit is rejected now rolls back its unpublished
  physical realm and routes synchronously, so owner teardown cannot leak it.

- Ancestor shutdown now fences new process reservations, signals exact remote
  descendants child-first, and waits for their close/peer proof before cutting
  the physical owner's output. Terminal callbacks can flush without reviving
  the tree; listener failures surface only after every local cleanup attempt,
  and authenticated owner death still settles finitely.

- **Worker output order and terminal drain are exact (ADR-0340).** One opaque
  process-wide admission state authenticates stdout/stderr write order across
  their independent raw-byte ports and gates terminal events on exact targets.
  Canceled global errors remain nonterminal, abrupt death claims no drain, and
  parent diagnostics, EOF, exit, and close retain Node ordering.

- Route retirement attempts every upstream teardown and still removes local
  process authority before surfacing one error or their aggregate.

- Worker-process consumers now share one first-terminal observer for truthful
  `exit` or physical `peererror` settlement.

- Federated same-realm exits always settle their owner-root PID; terminating
  one hidden worker thread no longer kills process siblings, and orderly
  Worker self-exit/control-close paths drain final stdio before teardown.

- **SyncRpc protocol violations are forensic and loud, never silent.** Two CI
  flake signatures (`SabRing: cannot writeRequest while a previous reply is
  unread`, `decodeReply: unknown frame discriminator 0x-1`) carried zero
  context. Now: every SabRing guard/corrupt/timeout throw appends the atomic
  header snapshot (`version/req/rep/reqLen/repLen`); an empty reply/request
  frame is named as the double-consume signature instead of `0x-1`;
  `SyncRpcClient.call` errors name the failing method and the previous call on
  the ring; the dispatcher's undeliverable-reply drop (both writers) logs a
  `console.error` naming the method instead of a silent `catch {}`. No wire or
  behavior change — messages and one log line only.

- **Failed Worker init no longer leaks its half-built process.** If SAB/Worker
  setup, bootstrap `postMessage`, or listener install throws, spawn closes all
  fixed process ports and rolls back the Worker/ring before rethrowing. Worker-
  side SAB attach and shared-global publication share entry finalization.
- **Dispatcher backstop is uncounted infra (ADR-0158, keepalive gap-e).** `SyncRpcDispatcher` now captures the HOST `setInterval`/`clearInterval` at module load and arms its backstop timer on them, instead of the realm's global `setInterval` (which a worker realm replaces with runtime-js's keepalive-counted wrapper). The infra timer therefore never enters the event-loop keepalive count, by construction (ADR-0152 §5 precedent) — removing the prior depth-1 count-then-`.unref()` coupling and any risk of pinning a nested child's (depth-2) drain. Guard: `sync-dispatch.test.ts` asserts the backstop arms the host timer, not the wrapped global.

- **A kernel worker crash is no longer swallowed.** `spawnKernelWorker`'s
  `error` handler discarded the event (`void ev`), so a module-eval crash looked
  like a silent boot hang — the host worker died with no error and no
  `{type:'exit'}`, leaving callers awaiting a reply hung forever with nothing in
  the console. It now `console.error`s the worker's message + stack before
  tearing down (mirrors the existing `messageerror` logging contract).

### Added

- **Entry-scoped URL-worker bootstrap envelope.** `WorkerEntryDescriptor` URL
  entries may carry typed `{protocol, payload}` metadata inside the existing
  init message. Worker boot publishes it as a non-enumerable shared global
  before pre-entry; kernel transports the opaque payload without runtime
  knowledge. Source entries cannot carry it.
- **Worker stdin EOF and live TTY control (ADR-0225/0230).** Ending
  `WorkerProcessHandle.stdin()` now posts an ordered `stdin:eof` frame before
  closing its data port. `WorkerProcessHandle.resize(cols, rows)` uses the
  physical control port, which stays live after logical user-IPC disconnect
  and closes only on worker exit/kill.
- **Drain-hook seam:** a run-to-completion child (`serve!==true`) awaits an optional event-loop drain (`setKernelDrainHook`) before reaping, so it exits on loop-empty like Node, not at top-level resolve; kernel stays Node-API-agnostic (ADR-0039). Child realm de-contaminated: `worker-entry.ts` runEntry uses an indirect dynamic import so bundlers don't inject infra (a dev HMR-client ping) that would pin the drain. The entry-run + drain + exit-outcome logic is the realm-independent `runEntryLifecycle` (pure, unit-testable for the serve-skip / await-drain / reject→exit1 paths without the COI-gated SAB realm — mirrors `finalizeWorkerEntry`).

- **ADR-0144 — kernel server-process model (`serve`).** `WorkerSpawnSpec` + `SpawnWorkerSpec` gain a public `serve?: boolean`. When `true`, a worker whose entry finishes setup WITHOUT throwing is NOT reaped — the kernel skips the exit message, port close, and `self.close()`, leaving the realm alive (its open ports/timers keep it live) until the parent terminates it. A run-to-completion process (`serve` absent/false) reaps the instant its entry settles, as before; a `serve` entry that THREW during setup still reaps. The teardown decision is the pure, exported `finalizeWorkerEntry(target, spec, outcome)` (realm-independent → unit-testable). This retires the `await new Promise<never>(() => {})` keep-alive hack (ADR-0077 follow-up) and is the P1 gate for ADR-0143 "D" (the owner-worker execution model). Hard kill unchanged; graceful stop deferred to ADR-0143 P5.
- **ADR-0084 — SAB ring + SyncRpc v2 wire (perf wave 4).** Four mechanisms over the
  sync-IPC stack, landed atomically with runtime-js (two-peer recompile):
  - **#18 zero-copy view.** `SabRing.readRequest`/`consumeReply` return a live
    `subarray` VIEW into the SAB instead of copying out (no per-read allocation).
    New contract: the view aliases the SAB and is valid only until the next
    same-slot write — decode synchronously (production callers do). The gate is
    preserved verbatim (success: decode-then-flip-IDLE; error/version: flip-then-throw).
  - **#17 waitAsync responder.** New public `SabRing.armRequest(timeout)`. The
    `SyncRpcDispatcher` arms a per-ring `Atomics.waitAsync` on REQ_STATE (the
    caller's `writeRequest` notify wakes it sub-ms) with generation-based
    cancel-on-detach and re-arm-after-reply; a single global backstop timer
    (50-100 ms) recovers missed notifies. Feature-detect → legacy
    `setInterval(pollIntervalMs)` busy-poll when `Atomics.waitAsync` is absent.
    **`pollIntervalMs` meaning changed** (observable public option): primary wake
    is now the notify, so it is backstop-only (clamped 50-100 ms) in event-driven
    mode; literal poll interval in fallback. `getActiveTimerCount()` keeps its 0/1
    contract (single backstop timer).
  - **#19 configurable payload capacity.** `WorkerSpawnSpec` + `SpawnWorkerSpec`
    gain a public `payloadCapacity?: number`; the parent sizes the ring AND stamps
    the spec from one value, the child attaches with it — explicit agreement, no
    coincidence-of-default. `SabRing`'s size guard tightened `<`→EXACT so a desynced
    capacity throws `RangeError` loudly instead of a wrong-slot read. Default 1 MiB
    NOT lowered (deferred, OQ-323).
  - **#23 SyncRpc v2 binary frame.** 1-byte frame discriminator (`0x00`=JSON,
    `0x01`=BINARY) prefixes every body; new `encodeBinaryReply` + `FRAME_JSON`/
    `FRAME_BINARY` exports; `decodeReply` branches on byte[0] (binary → `Uint8Array`
    value, no TextDecoder/JSON). The dispatcher auto-emits a binary frame for a
    `Uint8Array` handler value. Requests + errors stay JSON. `SYNC_RPC_PROTOCOL_VERSION`
    bumped 1→2 (pre-authorised by ADR-0032; the EPROTOVERSION guard still fires
    across the bump). Discriminator lives in the payload body, so the 20-byte SAB
    header is unchanged — `sync-rpc-echo.js` updated to write/strip the discriminator;
    `sab-ring-echo.js` (below the framing layer) unchanged. Per ADR-0084,
    citing ADR-0011/0032/0016 + `docs/perf/js-runtime-perf-audit-2026-06-05.md`.

- **ADR-0045 — Worker-process fork IPC (M6).** `WorkerProcessHandle` gains
  `send(message): boolean`, `disconnect(): void`, and emits `'message'` /
  `'disconnect'` events. `spawnKernelWorker` allocates a fourth
  `MessageChannel` (`ipc`) alongside the stdio trio and transfers it to
  the worker. `WorkerStdioPorts` (and the mirror `KernelProcessStdioPorts`
  in `shared-globals.ts`) gain `ipc: MessagePort`. Frame shape is
  `{ kind: 'ipc:message', payload }` / `{ kind: 'ipc:disconnect' }` (typed
  via new public `IpcFrame` export). Auto-disconnect on worker exit
  (natural or `kill`) — single `'disconnect'` event regardless of path.
- **`WorkerProcessHandle.stdout()` / `stderr()` / `stdin()` accessors.**
  Returns `@riftydev/io` `Readable` / `Writable` streams already wired to the
  worker's stdio `MessagePort` triple (start/onmessage/EOF on exit handled
  internally). Same instance is returned on repeated calls (singleton per
  handle). The raw `ports` field is kept for an interim release and marked
  `@deprecated`; new code should reach for the accessors. Removes
  hand-rolled `port.start()` / `port.onmessage` / push-null boilerplate
  from runtime-js (`wireWorkerStdio` dissolved into the kernel adapter —
  follow-ups doc item #3).

### Fixed

- **SyncRpc JSON-frame decode no longer feeds a SharedArrayBuffer view to `TextDecoder` (browser SAB path).** `decodeReply`/`decodeRequest` (`ipc/sync-rpc.ts`) called `TextDecoder.decode(body)` where `body` is a `subarray` VIEW into the ring's SAB (ADR-0084 #18 zero-copy). Browsers reject a shared-backed view (`TypeError: The provided ArrayBufferView value must not be shared`); Node is lax, so this passed every Node unit + conformance test yet threw the FIRST time it ran in a real cross-origin-isolated Worker — surfaced by the new `tests/e2e/execsync-sab.spec.ts` (guest `execSync` over real SAB + `Atomics.waitAsync` + v2 binary frame). Both decoders now copy out of the (possibly shared) view via `.slice()` before `TextDecoder.decode` (small JSON bodies — requests, `{ok,value|error}` / error replies); the binary frame body already copied. The v2 binary fast-path is byte-unchanged. Guard: `ipc/sync-rpc.test.ts` "JSON-frame decode over a SharedArrayBuffer view" (decodeReply value + error, decodeRequest) + the e2e (`hex === 'fffe00'`, which only the real byte-exact round-trip yields).

### Changed

- `ProcessHandle` sealed union no longer carries `send` on the shared base.
  `send(message)` now lives on `SameRealmProcessHandle` only;
  `WorkerProcessHandle` does not expose it. Callers MUST narrow on
  `handle.kind === 'same-realm'` before calling `send` — the type system
  reflects what each branch actually supports, and the previous throwing
  stub on the Worker branch (which `// @ts-ignore` callers could have
  reached) is gone. Internal change only: no caller in this repo was
  reaching for `handle.send` through the union, so the rename is a typing
  cleanup. Fork-mode IPC for Worker-backed children is still pending —
  see ADR-0011 phase 2 follow-up; when it lands, `send` joins
  `WorkerProcessHandle` additively.

### Removed

- **ADR-0039 — Node-API surface lifted to `@riftydev/runtime-js`.** The kernel
  no longer ships Node-shaped knowledge:
  - `installProcessShim` (Node-shape `process` global) and the internal
    `ProcessShim` interface have been deleted from `worker-entry.ts`. The
    kernel-spawned Worker no longer installs `globalThis.process` itself.
  - The `'execSync'` default handler in `ipc/default-handlers.ts`, the
    `ipc/script-resolver.ts` registration module, and the
    `ipc/recursive-runner.ts` Worker runner have moved to
    `packages/runtime-js/src/ipc/`. The kernel files are gone.
  - `setKernelRecursiveSpawn` (and the `RecursiveSpawnFn` type) are gone.
    The recursive runner now lives in runtime-js and statically imports
    `spawnKernelWorker` from `@riftydev/kernel`, closing the late-binding
    cycle that the original split worked around.
  - The kernel index no longer exports `registerDefaultHandlers`,
    `setExecSyncScriptResolver`, `ScriptResolver`, `RecursiveWorkerRunner`,
    `DefaultHandlerOptions`, or `ExecSyncPayload`. Callers import from
    `@riftydev/runtime-js/install-process` and `@riftydev/runtime-js`'s
    `ipc/handlers.ts` instead.
  - `getKernelDispatcher()` ships with **no** pre-registered handlers.
    Higher layers register methods explicitly at boot.

### Added

- **ADR-0039 — `KernelProcessSpec` published on Worker boot.** New
  `shared-globals.ts` exports `KernelProcessSpec`, `KernelProcessStdioPorts`,
  `KERNEL_PROCESS_SPEC_KEY`, `publishKernelProcessSpec`, and
  `readKernelProcessSpec`. The kernel-side worker bootstrap publishes a
  typed `{pid, ppid, argv, env, cwd, stdio}` snapshot on each spawn so the
  higher runtime layer can build its own `process` object (Node-shape in
  runtime-js, WASI-shape in runtime-wasi). The kernel itself never touches
  `globalThis.process`.
- **ADR-0039 — pre-entry hook on `worker-entry.ts`.** New
  `setKernelPreEntryHook(fn)` / `getKernelPreEntryHook()` exports let the
  host register a function the kernel calls between publishing the
  `KernelProcessSpec` and running the user entry. Runtime-js uses this
  hook to install its `installNodeProcessShim` for kind:'source' entries.
  Pass `null` to unregister.
- **`spawnKernelWorker` exported from the package root.** Previously
  reachable only via the deep `./src/spawn-worker.ts` path; now part of the
  `@riftydev/kernel` public surface so runtime-js's recursive runner can
  statically import it.
- **Typed cross-realm globals (P1 review fix).** New `shared-globals.ts` module exports `KernelSyncApi`, `KernelSabRing`, `publishKernelSyncApi` / `readKernelSyncApi`, and `publishKernelSabRing` / `readKernelSabRing`. Consumers (runtime-js `child_process-sync.ts`) now go through the typed read API instead of indexing `globalThis[KERNEL_SYNC_CALL_KEY]`. The string hook keys remain implementation detail but are re-exported for the rare test that needs to assert against them.
- **`ProcessHandle` discriminator (P1 review fix).** `ProcessHandle` is now a sealed `SameRealmProcessHandle | WorkerProcessHandle` union tagged by `kind: 'same-realm' | 'worker'`. Callers branch on `handle.kind` instead of probing for `handle.ports`; the worker-backed variant's `ports` is statically known to be present.
- **ADR-0032: SyncRpc protocol-version field.** Every SAB frame now carries
  a `u32` protocol version at offset 0 of the header. New exports:
  `SYNC_RPC_PROTOCOL_VERSION` (value `1`) and `SyncRpcProtocolMismatchError`
  (`code: 'EPROTOVERSION'`). `SabRing.writeRequest` / `writeReply` stamp the
  version before flipping the state slot; `readRequest` / `consumeReply`
  validate and throw on mismatch (state is cleared first so a forged peer
  cannot wedge the ring). `SyncRpcDispatcher` catches the throw and writes
  a versioned error reply at the caller's version so the caller can still
  decode the failure. Header grows from 16 to 20 bytes; the conformance
  fixtures (`tests/conformance/kernel/fixtures/{sab-ring-echo,sync-rpc-echo}.js`)
  were updated to match. Unit tests in
  `packages/kernel/src/ipc/sync-rpc.test.ts`. Pattern mirrors
  `service-worker/src/protocol.ts` `SW_PROTOCOL_VERSION` (ADR-0016).

### Changed

- **`ProcessManager` no longer leaks per-PID records or listeners.** Both
  `spawn` and `spawnWorker` now call `this.table.delete(pid)` AFTER the
  `exit`/`close` events have fired (the handle survives so callers can
  still read `handle.exitCode`); `parentToChild` / `childToParent`
  `EventEmitter`s and the public handle's listener map are stripped via
  `removeAllListeners()`. As a side-effect, a `spawn(..., ppid)` that
  names an already-exited parent now falls back to `DEFAULT_CWD` instead
  of inheriting the deceased parent's last `cwd`. `spawn-worker.ts`
  gained the symmetric `removeEventListener('message'|'error'|'messageerror', …)`
  for the kernel-side listeners it installs, plus a `clearSubscribers()`
  pass on the `onExit` / `onMessageError` arrays. New stress test in
  `tests/process-manager.test.ts` confirms 10 same-realm + 10
  Worker-backed children all return the table to empty and zero
  listener counts on the underlying `WorkerLike`.
- **Review fix (no silent stubs):** `WorkerHandle.send()` for Worker-backed
  children now throws `NotImplementedError('kernel.WorkerHandle.send',
  'ChildProcess.stdin/fork IPC pending M6 phase 2 — see ADR-0011')` instead
  of silently returning `false`. The previous return value matched Node's
  "no IPC channel" idiom but masked the real status: the kernel has no IPC
  bus for Worker-backed children yet. A new test in
  `tests/worker-handle-send.test.ts` pins the throw.
- **Review fix (ADR-0011 §2.11):** `SyncRpcDispatcher` is now a true
  singleton — the new `ipc/kernel-dispatcher.ts` module holds the
  module-level instance, `spawn-worker.ts` re-exports
  `getKernelDispatcher` / `clearKernelDispatcher`. The dispatcher itself
  drops the per-ring timer in favour of one global `setInterval` that
  iterates every attached ring; introspection helpers
  `getAttachmentCount()` and `getActiveTimerCount()` expose the invariants.
  Stress test in `tests/spawn-worker-singleton.test.ts` confirms 10 mock
  workers share exactly one dispatcher + one timer.
- **Review fix (review §1.10):** `spawnKernelWorker` now subscribes to
  `messageerror` alongside `error`. Deserialisation failures
  (structured-clone errors during `postMessage`) surface via
  `SpawnWorkerResult.onMessageError` and as a `'messageerror'` event on
  the `ProcessHandle` — they were silently dropped before. The worker is
  NOT terminated on messageerror (matches browser semantics).

### Added

- `WorkerLike` structural interface + `setWorkerFactoryForTests` /
  `clearWorkerFactoryForTests` test hooks (in the new `worker-like.ts`
  helper) so unit tests can substitute a stub for `new Worker(url)` and
  exercise the kernel-worker lifecycle in Node-only environments.

### Added

- Package skeleton. Implementation deferred to M6 (Processes).
- ADR-0011 phase 1: `ipc/sab-ring.ts` (`createSabRing`, `SabRing`,
  `RingTimeoutError`, `RingPayloadTooLargeError`, header layout
  constants) — SharedArrayBuffer + Atomics single-in-flight
  request/reply transport for sync IPC.
- ADR-0011 phase 1: `ipc/capabilities.ts` (`isSabIpcSupported`,
  `getIpcMode`) — capability gate for SAB vs. same-realm fallback.
- ADR-0011 phase 1: `worker-entry.ts` — kernel-side Worker bootstrap
  loaded by `kernel.spawn` (wired by phase 2). Exports
  `WorkerSpawnSpec`, `WorkerInitMessage`, `WorkerExitMessage`,
  `WorkerStdioPorts`, `WorkerEntryDescriptor`.
- ADR-0011 phase 2: `spawn-worker.ts` — `ProcessManager.spawnWorker(command, spec)`
  allocates a PID off the same counter as `spawn`, creates a `SabRing`
  + three stdio `MessageChannel`s, instantiates
  `new Worker(kernelWorkerUrl, { type: 'module' })`, posts the init
  message with transferables, and surfaces the worker's
  `{type:'exit', code}` as `exit` + `close` on the returned
  `ProcessHandle`. The handle exposes the parent-side stdio ports via
  `handle.ports` for stream adapters.
- ADR-0011 phase 2: `setKernelWorkerUrl(url)` / `getKernelWorkerUrl()`
  let the host supply the Vite-bundled kernel-worker chunk URL; the
  kernel never hardcodes a path. Missing URL → loud
  `NotImplementedError('kernel.spawnWorker', …)`.
- Subpath export `@riftydev/kernel/worker-entry` so bundler entries can
  `import '@riftydev/kernel/worker-entry'` to install the auto-bootstrap.
- ADR-0011 phase 3: `ipc/sync-rpc.ts` — JSON-over-UTF-8 framing
  (`SyncRpcRequest` / `SyncRpcReply` + `encodeRequest` / `decodeReply` /
  `decodeRequest` / `encodeReply`). Binary frames remain a follow-up
  (A-021).
- ADR-0011 phase 3: `ipc/sync-dispatch.ts` — `SyncRpcDispatcher` runs on
  the parent realm, polls each attached `SabRing` at 1 ms intervals,
  dispatches incoming JSON frames to registered handlers (sync or
  thenable), and writes the reply. Per-ring in-flight guard makes the
  dispatcher recursive-safe (an async handler can spawn a nested
  `execSync` without the polling timer double-dispatching the original).
  Timer is `unref`'d so it never holds Node alive on its own.
- ADR-0011 phase 3: `ipc/sync-client.ts` — `SyncRpcClient(ring)` runs
  inside a kernel-spawned Worker. `call<T>(method, payload, timeoutMs?)`
  encodes the request, `Atomics.wait`s on the reply slot, decodes the
  JSON, and rethrows server-side errors with `name` / `message` / `code`
  preserved. Constructor throws
  `NotImplementedError('SyncRpcClient', 'called from main realm — only
  valid inside a kernel-spawned Worker')` on non-Worker realms — keeps
  the "blocks the UI" failure mode loud.
- ADR-0011 phase 3: `ipc/default-handlers.ts` +
  `ipc/recursive-runner.ts` + `ipc/script-resolver.ts` — kernel default
  `execSync` handler. The handler parses `{cmd, opts}`, looks up the
  script via the injected `ScriptResolver` (set by the runtime-js layer
  through `setExecSyncScriptResolver` so the kernel stays
  filesystem-agnostic), and spawns a fresh kernel Worker via the
  `RecursiveWorkerRunner` (which the spawn-worker module wires to its
  own `spawnKernelWorker`). Recursive workers use PIDs from a dedicated
  counter (0xC0000000+) so they don't collide with `ProcessManager`'s
  public PID space.
- ADR-0011 phase 3: `worker-entry.ts` — exposes
  `__riftyKernelSyncCall(method, payload)` (key:
  `KERNEL_SYNC_CALL_KEY`) as a non-enumerable global. Backed by a
  `SyncRpcClient` bound to this realm's SAB ring. Higher layers
  (`runtime-js/builtins/child_process.execSync`) reach for this to
  delegate sync syscalls.
- `spawnKernelWorker` now returns the parent-side `dispatcher` and
  `ring` so higher layers can `dispatcher.register(...)` additional RPC
  methods. Default `execSync` handler is pre-registered.
- Re-exports: `setExecSyncScriptResolver`, `SyncRpcDispatcher`,
  `SyncRpcClient`, `KERNEL_SYNC_CALL_KEY`, `KernelSyncCall`,
  `registerDefaultHandlers`, `ScriptResolver`, `RecursiveWorkerRunner`,
  `ExecSyncPayload`, `SyncRpcRequest`, `SyncRpcReply`, encode/decode
  helpers.
