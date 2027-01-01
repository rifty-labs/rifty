# ADR 0377: No-COI resident tool and restart lifecycle

Status: Accepted
Date: 2026-09-04

> TL;DR: the generic no-COI Worker starts one caller-selected resident bin;
> the SDK owns its page preview bridge and explicit whole-realm restart.

## Context

ADR-0375 owns one generic Worker/VFS/runtime and completion-oriented
`install`/`runBin`; ADR-0376 owns their finite operation slot. Goal I4/I6/I10
adds a different lifetime: an installed bin listens after its launch returns,
agent writes drive its watcher, and a CPU-wedged realm can only be terminated
from the page. The existing cross-realm HTTP/WS and SW owner bindings already
carry preview traffic; no new transport is needed.

The restart must restore registry-attested runtime bindings without a hidden
network reinstall. It also reports whether a public `fs.writeFile` lacked its
flush acknowledgement when the old Worker ended. This is a signal, never a
workspace transaction or recovery claim.

Mechanism sweep:

- ADR-0376's Worker boolean remains the sole finite-frame admission slot;
  resident execution outlives its successful start result and does not hold
  that slot;
- runtime host maps correlate finite requests and settle peer death; the SDK
  lifecycle wrapper owns only generation replacement and public callbacks;
- net port registry, BroadcastChannel bridge and SW owner binding remain the
  existing preview authorities;
- package/stamp FIFOs, PTY/session gates and OPFS schedulers own other scopes;
  none can reboot this public sandbox or report its pending host write.

Candidates:

1. Keep one Worker; add `startBin`, page-owned preview wiring and explicit SDK
   restart with a host-held activation snapshot. Chosen: smallest interface,
   preserves one VFS/runtime and needs no network or durable journal.
2. Reuse the COI Workbench child-process fabric. Rejected: its SAB-backed
   process topology is unavailable on the target page.
3. Spawn a Worker per resident tool. Rejected: loses the one authoritative
   VFS/runtime and introduces unproven cross-Worker coherence.
4. Require callers to rebuild the sandbox, reinstall and mount preview pieces
   manually. Rejected: does not deliver the I6 restart/death/dirty surface and
   hides network retry in application code.

## Decision

1. `SandboxToolchain.startBin({cwd,binPath,args,port})` validates/copies exact
   caller fields, starts that installed launcher, waits for the requested port,
   mounts the existing page→SW→Worker HTTP/WS bridge, then resolves
   `{port,previewUrl}`. Package identity/version never selects this path. One
   resident bin per Worker; a second start fails loudly. Before launch, a
   one-second ref drain plus a zero-live-timer gate excludes prior callbacks;
   runtime eval/fs frames reject during the launch transition and the requested
   port must remain free. Auxiliary ports from the selected bin are allowed;
   its target must appear within ten seconds or the failed launch realm closes.
2. Successful install leaves an exact host-held activation snapshot: admitted
   bindings, source backend and recovery file bytes. Acknowledged public writes
   update it. A new memory Worker or backend flip restores those files before
   bindings; same-OPFS restart reopens its durable tree. No npm call,
   persistent manifest, retry or queue is added.
3. `ToolchainSandbox.restart({preview,beforeStart?})` is the sole generation
   replacement owner: terminate, boot one Worker, restore activation, run the
   optional repair callback through the new `RuntimeFs`, restart the resident
   request, then assign a cache-busted preview URL to the supplied iframe-like
   `{src}` target. Concurrent restart rejects; wedge detection stays caller-
   owned.
4. Existing `sandbox.runtime.on` remains the sole public lifecycle
   subscription: an unexpected Worker end emits
   `{type:'exit',reason:'error'}`; explicit restart emits reset and dispose
   emits nothing. The next restart report carries `unflushedWrites`, set when
   a public `fs.writeFile` was pending at peer end; a settled write reports
   false. No second callback owner is added.
5. The toolchain handshake bumps to `rifty.sandbox-toolchain/v2`; v1 peers fail
   before any operation because start/restore and install-result shapes are
   incompatible. Cross-realm preview/SW protocols, install/run settlement and
   OPFS authority remain unchanged. Resident late errors use Worker death.

## Corrections (active)

- 2026-09-04 — ADR-0378/0379 supersede only Decision 1's ref-drain and
  zero-live-timer gate. Loader-generation ownership plus live registration
  settlement excludes stale callbacks without rejecting harmless finite-bin
  cleanup; the existing-Worker lifecycle and all other decisions stand.
- 2026-12-23 — Decision 1's ten seconds bind a bin that lives on without its port. One that ends
  first (exit, fatal error, empty loop: `drainProgramEntry` from launch until the port is live)
  rejects then, as `SandboxResidentExitError` with `exitCode`, `stdout`, `stderr` (the bin's
  alone, collected in the Worker); a declared gap stays its own named throw. A read of stdin keeps
  the bin alive to the limit: the host may still write it. The realm's last program, it drains as
  a realm of its own (ADR-0594 §7 does not bind it): an unsettled top-level await ends 13. The
  limit runs on the host's timer: the guest's stops with its process, which left `startBin`
  pending for good once dying processes ran no timers (after 0.12.0). The failed launch still
  closes the realm; once the bin ended, after a flush of at most the same limit (storage that
  never answers must not hide the end). Fd 1/2 reach `runtime.on` as written.
- 2026-12-24 — Decisions 3/4, public `restart()` only (user decision): on OPFS, terminate comes
  after a page-side bounded flush of the old Worker. An `fs.stat('/')` probe must answer within
  1 s of the call (`RESTART_LIVENESS_TIMEOUT_MS`; none = a CPU-wedged realm, terminate now), then
  `fs.flush()` gets 30 s in total from the call (`RESTART_FLUSH_TIMEOUT_MS`, = the vfs report
  bound; its per-op timers start at admission, so they bound no total). `unflushedWrites` then
  also covers writes no SDK op acknowledged: true when a bound runs out, the flush rejects, or an
  op owning the realm (command, start-bin launch, project-fs: the resident-transition claim)
  refuses fs as busy — no wait for that op — or the OPFS Worker is gone (crashed: nothing could
  flush it). Memory storage, or a Worker that never finished its handshake (no guest ran): no
  wait, report as before. A public fs write or `writeFile` sent before `restart()` precedes the
  probe, so it lands within the bounds unless refused busy on arrival (a settled write: false);
  past them the report is true.
  Running code claims nothing (async eval, run-bin, install/open/apply-snapshot, resident): the
  barrier covers the ops pending when flush was asked (`reportingBarrier` snapshot); a write from
  then until terminate (up to the 30 s total on slow storage) may be lost unreported (the fs
  handler does not wait for a suspended eval; backlog `restart-loses-writes-after-flush-answer`).
  A restart from the caller's `exit` (error) listener sends no probe: the sandbox's own listener
  runs first and marks the controller crashed. `stopResident()` and the runBin/project
  replacements keep terminate-first (backlog `restart-loses-unbarriered-opfs-guest-writes`). Consequence "dirty
  marker covers unacknowledged public writes only" holds for those paths alone.
- 2026-12-26 — `stopResident()` and the runBin stop callback (user decision): they take the same
  bounded flush through the same chokepoint (`replaceWorker` → `flushBeforeRestart`): same bounds,
  same `unflushedWrites` outcomes, the after-flush window stays declared. A runBin retirement
  finds the Worker already gone (`host.ts` terminates on the `retire` answer, before the
  callback): no probe, its outcome is always `true` (gone Worker) and its report is dropped; the
  realm flushed itself before answering (`runInstalledBin`) and its recovery state carries the
  tree (marker: backlog `runbin-retirement-clears-unflushed-marker`). `dispose()` and the project
  replacement keep terminate-first (backlog `restart-loses-unbarriered-opfs-guest-writes`); the
  previous bullet's "for those paths alone" now means those two.
- 2026-12-27 — ADR-0693: Decision 1's ten seconds are thirty, or `startBin`'s `startupTimeoutMs`. The flush
  of what an ended bin wrote keeps its ten.
- 2026-12-27 — `dispose()` (user decision 2026-12-26; shape: epic manager): same chokepoint, same
  bounds, now `Promise<{unflushedWrites}>` by the same marker rules (was `void`). What a caller saw
  within the call stays there: refusal, preview, events; the controller's `close()` (ahead of the
  probe) rejects in-flight calls `WorkerTerminated` and refuses later sends `RUNTIME_NOT_RUNNING`
  (a call still awaiting readiness), as a terminated one does; only the probe and flush reach the
  Worker, through the fs `close()` returns. Only termination waits; until it, as in the
  restart()/stopResident() wait, the guest's servers answer the origin's other realms and keep
  their ports (declared, manager 2026-12-27; backlog `flush-wait-serves-sibling-realms`). The
  disposal promise, published before any teardown, alone owns the end: terminate, marker, report.
  The runBin-retirement failure path leaves the Worker to it; a project command's completion awaits
  it, then answers `'terminated'`, its stuck-thread replacement cut by `dispose()` too (the disposal
  never awaits the command: busy probe, no flush); a restart resumed after `dispose()` rejects at its
  next resumption, before marking, terminating or connecting children; a `startBin` answered in the
  call's tick rejects, mounting no preview.
  Unawaited `dispose()` + reopening the namespace: no in-page wait (manager, 2026-12-27; no
  per-namespace mechanism for one corner); the reopening waits at the writer guard (ADR-0428),
  past its `startupTimeoutMs` a retryable reject, `occupied` or the handshake timeout (README). Only the project replacement keeps
  terminate-first now; "for those paths alone" means that one.
- 2026-12-27 — a project command and a `project.fs` call no longer refuse fs (ADR-0418, same
  date): amid a command `restart()`, `stopResident()` and `dispose()` take the bounded flush too, so what it
  wrote is kept. The report is still `true`: the command ended with unknown effects. Only a
  start-bin launch refuses.
- 2026-12-27 — ADR-0697: the probe of the three callers is a stop (same bounds; busy in a start-bin launch, beside a command only a liveness answer: the command is neither waited for nor killed): the owner's
  program dies in place, its store takes no new write, its ports end, only fs answers and the ports it has open reach the page. The
  after-flush window of the 2026-12-24 bullet is closed for the owner realm (backlog
  `restart-loses-writes-after-flush-answer`: left only beside a command, reported); of the 2026-12-27 bullet's declared servers only a child
  process's still answers until terminate (backlog `flush-wait-serves-sibling-realms`, narrowed).
- 2026-12-28 — the flush of `restart()`, `stopResident()` and `dispose()` is asked as the last one (`flush`,
  `last`): landed or failed, with no native write or read under way, the Worker closes its writer guard
  (ADR-0428), answers `ended` and ends its realm. The next one waits for no thread the browser still runs,
  and the program gets no task after the answer. All it wrote is in that answer, so it also speaks for a
  `dispose()` that cut the restart's wait. With I/O under way it only answers and runs on: a `dispose()`
  asks again, `terminate()` frees the guard, as before. Whatever the page throws from the answer on, the
  old Worker is let go. `close()` returns nothing now: stop and flush are `ending`'s. The whole order of the
  end, and who ends the Worker in each case: ADR-0697, correction 2026-12-29.
- 2027-01-01 — B16 (coordinator decision). Memory storage, one rule for the report of `restart()`,
  `stopResident()` and `dispose()`: `false` only if the Worker was sent no resident's start but ones it
  refused and went on, or the page took the resident's files as it ended. Nothing vouches for its writes otherwise, and the page cannot tell whether it wrote
  (routes: backlog `no-coi-bin-memory-restart`). A resident that ends by itself hands its recovery image over
  in its end frame, as a retiring runBin does (ADR-0601). The page checks it as a command's result; one the
  check refuses never replaces the page's own (what the check misses: backlog `no-coi-bin-memory-restart`).

## Consequences

- Shared-memory-free installed dev tools get one generic resident lifecycle;
  Vite 7 is only the end-to-end HMR fixture.
- Explicit restart recovers an alive-but-blocked realm and visibly reloads the
  preview; automatic detection/reconnect remains absent at tier `works`.
- Runtime activation state survives only this page-owned restart object. Full
  page reload promises the flushed tree, not automatic resident restoration.
- The host-held file snapshot adds install-time memory proportional to the
  installed tree; it is copied back only for memory recovery/backend change.
- The dirty marker covers unacknowledged public writes only; no journal,
  exactly-once, crash consistency or hidden retry is claimed.
