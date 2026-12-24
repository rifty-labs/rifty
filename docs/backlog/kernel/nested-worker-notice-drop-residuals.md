---
area: kernel
status: draft
title: A realm that ends itself right after terminating a nested Worker is retained by Chromium
created: 2026-10-25
why: ADR-0548 covers ancestor kills only; a guest kill or child exit followed by the realm's own exit still drops the child's termination notice and leaks the realm thread and every ancestor
user_story: As a dev whose Node script kills its child process and then exits, I want every Worker thread released, but today the script's realm and its parent stay alive until reload
sources: [docs/adr/kernel/0548-ending-realms-leave-nested-workers-to-the-context-destruction-cascade.md, docs/process/traps.md]
code: [packages/kernel/src/process-manager.ts, packages/kernel/src/spawn-worker.ts, packages/kernel/src/worker-entry.ts, packages/runtime-js/src/ipc/no-coi-child-process.ts, packages/workbench/src/support/support-worker.ts]
---

## Context

Mechanism and standalone repro: ADR-0548 §Context, trap
`nested-worker-notice-drop`. ADR-0548 releases nested Workers only in a realm
an ancestor kill is ending. A realm that ends on its own after an explicit
nested `terminate()` is not covered.

Observed on the ADR-0548 tree (macOS arm64, Chromium 148.0.7778.96, 2026-10-25),
temporary browser-unit probe: `top` spawns `mid` 20 times; `mid` spawns `leaf`,
then on `leaf` stdout calls `leaf.kill('SIGTERM')` and, in `leaf`'s `close`
handler, spins 50 ms and calls `process.exit(0)`. `node top.mjs` exits 0;
6 s later 21 extra Workers remain (20 `mid` + `top`), 2 of 2 runs. Same
script shape as `tests/browser-unit/nested-worker-retirement.spec.ts` with
`MID` replaced by the above.

Standalone (`reference/nested-worker-notice-drop-repro`, varied by hand):
parent `terminate()`s child, busy 5 ms, `close()` in the same task → 15/15
retained; a `setTimeout(0)` before `close()` → 0/15; terminate, yield, then
busy 200 ms while the page terminates the parent → 15/15. No script-visible
signal follows Chromium's `WorkerThreadTerminated`, so no yield or deadline
proves the notice ran.

Other shapes of the same drop, not measured:

- Workbench shutdown over a live run at the owner level: the owner terminates
  its run Workers while live, then self-closes; 0 of 15 rounds retained in
  `nested-worker-retirement.spec.ts` after ADR-0548.
- Direct kill of a nested intermediate process whose host survives: frames
  carry `cascade: false` before the host fences it; no product caller:
  `process.kill(pid)` goes as `control:signal`, and the host fences the target
  before it ends what runs below (shell `kill -TERM` is a loud gap).
- `spawnKernelWorker` `rollbackFailedSpawn`, `no-coi-child-process.ts`
  cleanup `terminate()`, `support-worker.ts` child `terminate()` followed by
  `check-sandbox-support.ts` terminating the support Worker.
- no-COI forwards `cascade` (`no-coi-child-process.ts` `remoteControl.kill`)
  but its raw cleanup `terminate()` ignores the latch, so no carrier can
  discriminate the bit there yet.

Owner: kernel process lifecycle. Trigger: a zero-Worker poll or renderer
thread growth after a guest-initiated exit, or a Chromium release that changes
the drop. Next probe: commit the 21-Worker carrier above as RED, then decide
between an upstream Chromium report (publishing — user confirm) and a
topology that keeps Workers out of guest realms.

2026-12-07 (#614 review, prod playground `test:e2e:prod`, Chromium, fresh page per series, extra
kernel Workers counted 8 s after each command): the guest-kill and child-exit shapes above leak on
`main` (5dbf7d077). Dev browser-unit server (5 s after): `terminate(); exit()` 0 of 6, `spawn` →
`'close'` → `exit()` 5 of 10 (#614: 0 of 6, 4 of 10). Production: `w.terminate();
process.exit(4)` with a booted `worker_threads` Worker: 20 of 20 runs left a Worker (main and #614 alike;
an earlier 6-run series on main 3, then 4-run 2). `spawn('node', …)` → `'close'` → `process.exit(8)`: 9 of
20 on main, 11 of 20 with #614 (its exit path is main's there). Same shapes leave 0 on both: `exit()` beside a
live thread, in `'online'`, inside the thread, after `execSync`. Each leaked Worker keeps its realm and wasm
memory (`kernel/coi-page-wasm-out-of-memory-after-many-children`). #614 blocks `exit()` only in a realm that
never created a Worker, so it adds no such shape (`runtime-js/node-eval-work-queued-at-exit-runs`).

2026-12-09 (ADR-0548 Correction; was `kernel/vite-build-kernel-worker-outlives-exit`, #565): a Worker
ended in the process's own `'exit'` listeners was this drop's most frequent product trigger:
rolldown's WASI binding ≥ 1.3.4 `terminate()`s its threads there at every `vite build` exit, and
15 of 52 local Vite 8.4.1 builds (i5-13600KF, WSL2, load 0.4–8) kept the `vite` realm, unresponsive
to CDP; with that listener cut from the installed binding 0 of 12. Plain guest: two idle threads,
`terminate()` in `'exit'`, `exit()` → 20 of 20; threads parked in `Atomics.wait` (JS or wasm
`memory.atomic.wait32`) 0 of 54 — a busy Worker's termination completes ~2 s later, after its
parent's. Now covered: a Worker ended once the end began (`exit()`, natural, fatal) is released to
the realm's end (browser-unit `worker-end-at-process-exit.fault`, e2e-prod `worker-exit-shapes`
`exl.cjs`). Left: a Worker ended, or exiting by itself, shortly BEFORE the end begins (the shapes
above: `terminate(); exit()`, an async child's `'close'` then `exit()`); compat process.md row «A
nested Worker ended shortly before its process's end begins». Class kill: the topology option below
(done for `worker_threads`, below; for `spawn` children: a separate PR, decided 2026-12-24, after #1240, #1054
and #1376 land). Main reason: wrappers like cross-env (`spawn` → `'close'` → `process.exit()`), 9 of 20 runs
leave a Worker.

Dedup: no backlog item, goal map, trap or declined concept covered the drop
before ADR-0548; this records only what ADR-0548 leaves.

2026-12-16 (#825, ADR-0548): a finished `serve` leaf parks after the handoff
only when its guest caller physically owns it. Unmodified `spawn-sync-inherit`
shell-pump, alternate 20 each against 3c00337aa: main retained 10, parked 0.
Chromium 148, production, 20 parent exits 1.9–2.1 s after child close: 0 retained.
Work starting at 1.9 s and blocking 260 ms before exit: 0/20. The physical end remains asynchronous. A parent shutting
down across that notice, a child killed before its own exit, a `worker_threads`
thread or a child that created a kernel Worker can still hit the drop. A former
parent must process its own notices even with an empty process table. No-COI
uses its own constructor and cleanup.

`shell-kill`, Chromium 148, alternating with `f1f0aeaf7`. The launcher kills
the live bridge and leaf, then relaunches synchronously. Parking that relaunch
(`84cf98719`) retained the launcher 7/12 vs main 0/12. It was the only parked
Worker. Self-closing just that sibling left 0/10, parking only it 4/10,
separating the forced retirements by 80 ms 7/10. Main with a 5 ms delay
before the relaunch's own close left 1/10. Cause of the sibling effect unknown.

Direct guest children only, same test 0/12 on both. With a guest outer process
still alive 5 s after launcher close, main 2/12, direct only 3/12. No Worker
parked on either tree in those runs. The live-child kill window remains.
Ordinary async siblings, one finishes and the other kills a blocked child
and exits while their parent stays alive: 0/12 retained on both trees,
despite the first sibling parking in all 12 direct-child runs.

2026-12-23 (ADR-0647): a `worker_threads` Worker is created and ended by the realm that serves its
creator, so a terminal program and its threads hold none and the `terminate(); exit()` shape leaves
0 Workers (`worker-thread-host.fault`). Left: async `spawn` children, nested in their guest parent, and
the threads of such a child, nested there too.

2026-12-24 (#1240 review), dev browser-unit, both trees at once in one run, extra Workers 5–15 s after
the last run; all of them answer no CDP call. Parent `spawn`s a child, `SIGKILL`s it on its first
output and ends in the child's `'close'`:

| Child, how the parent ends | main da77e00f3 | ADR-0647 |
|---|---|---|
| no threads, drained loop | 51 of 160 | 48 of 160 |
| 4 starting threads, drained loop | 1 of 160 | 47 of 160 |
| 4 starting threads, `process.exit()` after 0 / 15 / 100 ms busy | 42 of 45 | 38 of 45 |
| 4 threads, ends by itself, parent's loop drained | 14 of 20 | 0 of 20 |

One drop, hit or missed by when the child's end lands in the parent's: ADR-0647 moves that moment for
a child with threads (it now leaks as one without). Likely because the child no longer waits for
Workers nested in it; not measured.

2026-12-16 (#825), rejected ring wake. Chromium 148, five runs each, real
`SabRing.waitReply` blocked when the owner called `terminate()`. A following
`Atomics.notify` woke one caller, which waited again (no reply), physical close
2002–2006 ms. A reply closed in 2–4 ms but ran the continuation, `finally` and
following guest code 5/5. A version mismatch closed in 2–3 ms but ran `catch`,
`finally` and following code 5/5. A killed synchronous caller must not resume.

2026-12-23 (#1230, review of #1054), no-COI, Chromium 148: a process that ends by itself right after its
child. `no-coi-child-processes.spec.ts` `nested.cjs (preferred)`: 1 of 40 on main `806a0a49b`, 1 of 40 with
#1054. The cleanup of `no-coi-child-process.ts` terminates the ended child; the parent's drain is over and its
own parent terminates it. Same without rifty (`reference/nested-worker-notice-drop-repro/ends.mjs`, 40 each,
the parent busy 5 ms after its report): what stays is the parent, 38; after `setTimeout(0)` 37; after a Web
Lock the child held 20, so its release is no proof the notice was read; after 20 ms 0; child left to the
parent's end 0.

Tried and dropped: the parent's loop held 20 ms from the child's `terminate()`. 480 parents each, five at a
time, alternating on main `806a0a49b`: 17 kept without, 6 with. Not worth a timer that proves nothing.

Topology: one owner creates every Worker, none is nested. `t3/worker-threads-ring-owner` (#1240) does it
for `worker_threads`; the same for child processes would end this leak too. To decide after that PR lands.
