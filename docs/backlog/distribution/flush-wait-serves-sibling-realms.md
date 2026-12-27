---
area: distribution
status: draft
title: During the OPFS flush wait of restart(), stopResident() and dispose() the guest's servers still answer the origin's other realms
created: 2026-12-27
why: The page stops sending at the call, but the old Worker's servers keep answering other sandboxes and tabs of the origin and hold their ports until terminate (usually ms, up to 30 s); after the call a disposed or stopped resident still serves, a rebind gets EADDRINUSE (unless the claim's denial misses its deadline, backlog listen-claim-window-busy-owner), and a served request's write may be lost while unflushedWrites says false
sources: [docs/adr/distribution/0377-no-coi-resident-tool-and-restart-lifecycle.md, packages/rifty/README.md, tests/no-coi/sdk-dispose-flush.fault.spec.ts]
code: [packages/rifty/src/sandbox-restart.ts, packages/net/src/registry.ts, packages/net/src/cross-realm/loopback.ts, packages/net/src/cross-realm/port-claim.ts, packages/net/src/cross-realm/realm-life.ts, packages/workbench/src/workers/no-coi-owner-core.ts]
---

## Context

Found in the cross-review of PR #1754 (GPT Astra, round 2); declared there by the manager
(2026-12-27): fix in its own PR, not #1754. On OPFS `restart()`, `stopResident()` and, since
#1754, `dispose()` keep the old toolchain Worker alive through `flushBeforeRestart` until its
flush answers or a bound (1 s liveness, 30 s total) runs out. After `dispose()` the page side is
closed then (preview torn, `ToolchainRuntimeController.close()` refuses every new send); during the
`restart()`/`stopResident()` wait the preview is still mounted (torn after the flush). Either way a
guest server keeps answering other realms of the origin: `registerPort`
(`packages/net/src/registry.ts`) opens `serveSiblingRealms` (`cross-realm/loopback.ts`) — a
BroadcastChannel per port plus `holdPort` — and the bind-claim answerer
(`cross-realm/port-claim.ts`, see backlog `listen-claim-window-busy-owner`) refuses the port to
other realms; only `unregisterPort` or the realm's termination closes them. `restart()` and
`stopResident()` on main have the same window (`replaceWorker` awaits `flushBeforeRestart(current)`
before `current.dispose()`).

Observed, Chromium, required OPFS, real Workers:

- Row `tests/no-coi/sdk-dispose-flush.fault.spec.ts` "… wait: the resident still answers another
  realm and holds its port; after the await it does not", for `dispose()`, `stopResident()` and
  `restart()` (5/5 each): a client sandbox's fetch sent within the wait is served by the old resident
  and its bind of the port gets `EADDRINUSE`; after the await the fetch fails and the port binds
  (`restart()`: only the relaunched resident answers).
- Review probe (one-off, not kept in the repo): disposal window 5 ms typical; a request served after `dispose()` persisted
  (`/after` read by a fresh sandbox), report `unflushedWrites: false`.
- Loss, 2026-12-27, one-off probe not kept in the repo: a client fetching the resident in a loop across `dispose()`: 12/12 runs lost
  the writes of the last 2–4 requests served, every report `false` — the window of backlog
  `restart-loses-writes-after-flush-answer`.

What would close it: at the one chokepoint, for all three callers, the realm stops serving other
realms before the probe (every sibling channel and port hold released; a `listen()` during the wait
opens none), the nested runtime Worker and child-process realms included — likely (unverified) a
Worker protocol and kernel change. With the page's `close()` it is one admission/close lifecycle across the seam
(`docs/process/rules/fault-classes.md` §Seam contract). Quiesce-then-flush would also close
`restart-loses-writes-after-flush-answer`. Kill condition: the row's `during` flips (fetch fails,
port free) for each of its three callers.

## Question

Does the realm stop serving other realms only, or stop guest turns altogether before the final
flush (closing `restart-loses-writes-after-flush-answer` too)?

## Challenge

challenge: 2026-12-27 — not run (just-file capture of a declared gap; README §Challenge).
