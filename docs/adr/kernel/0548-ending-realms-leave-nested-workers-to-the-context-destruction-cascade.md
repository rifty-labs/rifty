# ADR 0548: Ending realms leave nested Workers to the context-destruction cascade

Status: Superseded by ADR-0666
Date: 2026-10-25

> TL;DR: a realm that an ancestor kill is ending never calls `Worker.terminate()`
> on its nested Workers; it retires their rifty channels and its own termination
> ends their threads.

## Context

Chromium 148 (`branch-heads/7778`, `third_party/blink/renderer/core/workers`):
a child's termination notice (`DidTerminateWorkerThread` →
`WorkerThreadTerminated`) is posted to the parent context's `kInternalDefault`
queue. A parent's `PrepareForShutdownOnWorkerThread` (after `terminate()`, or
at the end of a `close()` task) disposes that queue, dropping a queued notice.
`num_child_threads_` never reaches 0, so the parent — and every ancestor
waiting on it — keeps its thread and isolate until the renderer dies. A child
terminated by its parent's own context destruction posts after the runners
switched to `CleanupTaskRunner`, so it is never dropped. No script-visible
signal follows the notice.

Standalone repro (page → parent → child, no rifty): parent terminates child
then stays busy, page terminates parent: 20/20 parents retained, renderer OS
threads 15 → 54 without CDP. Page terminates the busy parent instead: 0/20 with
1 or 8 children. KerfDesk PR #1288 reports the same drop.

ADR-0333 orders an ancestor kill child-first: realm R terminates its federated
child C, publishes `process.settle` through a blocking ring call, then its
owner cuts and terminates R about one task later — the drop's exact shape.
CI: Workbench close retained the owner and reopened Vite
(`workbench-vite-lifecycle.spec.ts`, 4 of 4 browser-unit reds 2026-10-23..25);
closing a Workbench over a live Vite run retained two Workers 6/10 locally.

## Decision

- `control:kill-tree` carries a required `cascade` boolean: the sender is
  committed to ending the realm that hosts the target — the route's physical
  owner or one of its tree ancestors has an admitted kill, or the sender's own
  realm is ending.
- A realm receiving `cascade: true` latches `ProcessManager` one-way as ending.
  The terminal sequence is unchanged (fence, child-first signal, cut, drain,
  `exit`/`close`, settlement — ADR-0333); only the physical end becomes
  `SpawnWorkerResult.release()`: input closed, ring detached, listeners
  removed, error guard kept, no `terminate()`. Every frame an ending realm
  sends carries `cascade: true`.
- A live realm (owner root, a parent outliving its killed child) still calls
  `terminate()` at once.
- Correction to ADR-0326 §Finite process: for a Worker of an ending realm, the
  physical termination proof is the committed ancestor termination of its host
  realm; `terminate()` returning never proved thread release.

## Consequences

- A released child stays a fenced zombie (ring, ports and input closed) until
  its host ends: one owner task, bounded by the 1 s descendant deadline plus
  Chromium's 2 s forcible termination of a busy host.
- Residuals (`backlog/kernel/nested-worker-notice-drop-residuals`): a guest
  kill or a child's natural exit just before its realm ends; a nested child
  that self-closes; `spawnKernelWorker` rollback; Workbench shutdown over a
  live run at the owner level (closed: Correction 2026-12-25); the support
  probe Worker.
- Kill condition: Chromium delivers a child's termination notice queued before
  its parent's shutdown. Re-run
  `docs/backlog/kernel/reference/nested-worker-notice-drop-repro` on each
  Chromium bump (`explicit-busy` retained → workaround still needed).
- Proof: `tests/browser-unit/nested-worker-retirement.spec.ts` (RED 21 retained
  Workers per run; green) and the unchanged zero-Worker assertion in
  `workbench-vite-lifecycle.spec.ts`.

## Correction — 2026-12-09 (a realm's own exit)

A process's `'exit'` listeners that `terminate()` its Workers hit the same drop: rolldown's WASI
binding ≥ 1.3.4 does so at every `vite build` exit (`__disposeWasiBindingAtExit`), and the realm is
ended ~60–110 ms later. Vite 8.4.1, local: 15 of 52 builds kept the `vite` realm (CDP: no answer to
`Runtime.evaluate`/`Debugger.enable`); the same binding with that listener cut 0 of 12; plain guest
(two idle `worker_threads` Workers, `terminate()` in `'exit'`, `exit()`) 20 of 20.

- Kernel: a realm-wide exit mark (`markRealmExiting`, a `globalThis` key like #614's spawn latch: a
  production realm holds two kernel copies). A process whose parent ends its realm after its exit
  (`awaitTermination`) sets it when its end begins (`exit()`, natural, fatal) and clears it when the
  end is called off (a throwing `'exit'` listener makes `exit()` throw, Node; a canceled fatal
  report). While set, `endWorker` releases and the mark keeps it; the call-off runs each kept
  `endWorker` again, which terminates unless an ancestor kill ended the realm meanwhile. Kept in the
  mark, not left to the terminal's finish: a quiet child's SIGTERM (`child.kill()`) finishes inside
  the exit (#688 review).
- Cost: a released Worker's JS runs until the realm ends; rifty's channels are cut, its
  `SharedArrayBuffer` writes and browser APIs are not (Node stops it at `terminate()`).
- Inputs of `endWorker`: this ADR's latch (an ancestor kill, one-way) and the mark (the realm's own
  process, reversible). One chokepoint; no other caller decides release.
- Not covered (residual, `backlog/kernel/nested-worker-notice-drop-residuals`): a Worker ended, or one
  that exits by itself, shortly before the end begins. A signal's default action runs no guest code
  in rifty (no listener but `SIGUSR2`), so it ends no Worker first.
- Proof: browser-unit `worker-end-at-process-exit.fault` (red on main: `exit()` 3/3, a Worker's own
  `exit()` 3/3), e2e-prod `worker-exit-shapes` `exl.cjs` (red on main), kernel
  `process-manager-tree.fault` (the mark set by another kernel copy; a SIGTERM finished inside the
  exit; an ancestor kill before the call-off keeps the release), browser-unit
  `worker-end-at-process-exit.fault` called-off row (parked threads and a parked `fork` child killed
  with `kill()` end while the process lives on), node-file
  `worker-threads-terminate-in-exit-listener-*` (the released Worker writes, prints and posts nothing).

## Correction — 2026-12-16 (a leaf's own end, #825)

A child can finish before its caller begins exiting. Its native `close()` then races the
caller's shutdown even if the parent defers `terminate()`. Reproduced with plain
`spawn` → `'close'` → `exit()`, and with the empty stderr then stdout callbacks npm
11.21.3 uses before exit. A pending stdin write is unnecessary.

- Park in `awaitWorkerTermination` only for a finished `serve` leaf process whose
  guest caller created its Worker. The caller can exit on the child's close and
  drop the notice. Require the exit mark, no kernel Worker ever created, the
  output cut, exit handoff and closed ports. A failed handoff still self-closes.
  The parent already calls `terminate()` or has committed to the cascade. No timer,
  later guest task or extra acknowledgement. ADR-0144's pre-entry failures still close.
- The Workbench outlives its commands. A synchronous inherited spawn belongs to
  the caller's creator, so the waiting caller cannot drop its notice. Both paths
  still self-close. Parking the sync relaunch in `shell-kill` retained its sibling,
  the launcher, in 7/12 runs (main 0/12). Why parking a sibling changes the rate
  is unknown. Separating the two forced retirements by 80 ms still left 7/10.
  Ordinary async siblings (one exits, the other kills a live child and exits)
  retained 0/12 on both main and the direct-child rule.
- `worker_threads` retains the previous self-close path and notice race. A parked
  thread's pending `Atomics.waitAsync` can consume another thread's wake after
  `'exit'`. The natural-exit row in `worker-end-at-process-exit.fault` compares
  with Node. Explicit `process.exit()` already parks before this finalizer
  (`backlog/runtime-js/worker-thread-explicit-exit-waiter`).
- The Workbench owns persistence and its lock. Node children use synchronous RPC.
  A local fd holds a path and offset. Input disposal, child settlement and the output
  drain stay in the parent. Physical shutdown is outside `'close'` and `run.close()`.
  A guest's unreleased Web Lock (`navigator.locks`) or OPFS sync access handle
  can stay held until physical shutdown, about 2 s after `run.close()`.
  A guest's raw `globalThis.Worker` bypasses the kernel spawn latch and can keep
  running in that interval (450 ms broadcast before narrowing, 20/20, main 0/20).
- Chromium 148 forcibly ends a parked thread about 2 s later. In a production burst
  of 50 sequential children, peak new Workers 2 → 10, renderer RSS 572 → 658 MiB.
  Waiting 50 ms to terminate a released child instead let it broadcast after close
  (3/3), despite cut stdio.
- Never park a former parent. The end of its last child proves nothing about the
  queued notice. A parent ending as Chromium forcibly retires a leaf can still
  meet the drop. See `backlog/kernel/nested-worker-notice-drop-residuals`.
- Proof: `worker-end-at-process-exit.fault` (busy close, late broadcast, thread
  waiter), `spawn-sync-inherit` (sync relaunch releases its Web Lock, unchanged
  `shell-pump` 0/20 retained). Against `f1f0aeaf7` in Chromium 148, npm's flush
  then exit 6/20 → 0/20, plain spawn then exit 3/20 → 0/20.

## Correction — 2026-12-24 (ADR-0666)

No guest realm holds a kernel Worker: `cascade`, `release()`, the exit mark and the parked leaf are
gone. §Context stays the reason why; the page and the owner, which outlive what they end, still
`terminate()`. no-COI children stay nested and were never covered here.

## Correction — 2026-12-24 (ADR-0673)

no-COI children are hosted by the owner: no guest realm in either tier holds a Worker.

## Correction — 2026-12-25 (the Workbench owner outlives what it ends, #1572)

"The owner outlives what it ends" failed at `workbench.close()` and at `project.close()` then
`workbench.close()`. The owner ends esbuild and Vite, then itself a few ms later. On main esbuild's
thread stays ~2 s after its `terminate()`, the owner's end lands inside that, the notice is dropped,
and the page keeps the owner until reload. With the owner idle, the same esbuild ends 13–57 ms after
`terminate()`. v0.13.0: every thread gone by +34 ms (esbuild nested in Vite then, ADR-0666 moved it
to the owner, #1441).
- Shown: after `terminate()` esbuild makes a sync `kernel.stdin` call on the ring the owner just
  detached. Refuted as the cause: waking that wait (prototype) left the project order 12/300 red.
  Assumed, not shown: the owner's own shutdown is what holds the child's end for ~2 s.

- A realm notes when it last `terminate()`d a Worker it made (`noteWorkerEnd`, kernel
  `shared-globals`; a `globalThis` key, a realm holds two kernel copies): `spawn-worker` teardown and
  the hosted-Worker host. A hosted Worker's creator-side end is an RPC; its host notes.
- The owner's end, clean or failed (`endWorkbenchOwner`), settles not before
  `lastWorkerEnd() + 250 ms`, idle, before its exit frame; it reads again after each wait (a delayed
  kill may end a Worker meanwhile). No browser signal says a notice was delivered;
  250 ms ≥ 4× the slowest idle-owner end seen (57 ms, loaded host). No recent end → no wait.
- Kept: `close()` settles after the owner's physical exit; the writer guard
  (`.rifty-replica-v1/writer.lock`, ADR-0428) is a SyncAccessHandle freed only at thread end, so
  the idle sits before the exit, never after it.
- Cost: `workbench.close()` over a live run ~10 → ~260 ms. No change without a Worker ended in the
  last 250 ms.
- Residual (`backlog/kernel/nested-worker-notice-drop-residuals`): a child whose end takes longer
  than 250 ms (counted from its `terminate()`, a busy shutdown spends it); a Worker ended after the
  last read, in the entry's drain before `self.close()`; a hung owner, a throw before
  `endWorkbenchOwner`; a page kill. A fatal owner waits too. The no-COI host and toolchain owner
  (`runtime-js/src/host.ts`); the support probe.
- Proof (Chromium 148, 2 busy loops, same machine):
  - `nested-worker-retirement` live-close row: main b8f788a93d 7/300 → 0/300. New row, project
    close then Workbench close: main 14/300 → 0/300.
  - A 30 ms busy owner (traced; main 9/9 red), before its self-close: 0/36 each order; right after
    `terminate()`: 0/36 each order. A `for(;;){}` child: 0/21 each order.
  - `owner-end.test` (manual clock: no end before 250 ms, an end during the wait moves it, none
    without a recent end, a failed flush still waits; host clock: idle, not before 250 ms, an end
    during the wait moves it), the owner
    contract row (real owner, host clock), kernel `spawn-worker-notes-end` and `hosted-worker.fault`.
