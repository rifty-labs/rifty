# ADR 0749: A child's death of a signal reaches its parent as an event of its own: a zombie until then

Status: Proposed
Date: 2027-01

> TL;DR: a same-realm child killed by a signal dies now and is reaped `REAP_AFTER_MS = 3` ms later as
> an event of its parent's loop; until then it is a zombie: in the table, `kill` answers, `ps` omits it.

## Context

Same-realm and no-COI children: death, the parent's `'exit'` and the end of the pid were one
synchronous `settle` inside `kill()`. `process.kill(pid, 0)` right after a kill was `ESRCH`, the
`'exit'` ran among the sender's microtasks (parity `child_process/child-death-event`, red on main).
Node: the child dies in the OS's time (~1 ms on a quiet machine), SIGCHLD is read by a later poll; microtask and `nextTick`
chains of any depth come first (by construction), so do a few `setImmediate` turns; a 50 ms timer
comes after. COI Worker children (ADR-0666) have a zombie already; B13(a) Stop to children needs one.

## Decision

1. `settle` splits: death now (descendants, `abort`), reap later (codes, `'exit'`/`'close'`,
   retire). Deferred only for a death of a signal (`terminate`) of a program's own child, its parent
   not ending. The mark is on the child: `ChildProcess` start gives the kernel its parent's loop
   (`heardByLoop`) when the child is same-realm and its parent is the process that runs the code (the
   sandbox's program, a no-COI project command, a COI Worker's program, `runBin`, an isolate guest, a
   same-realm child). A host's glue — a terminal job, a child of `sh`, of a built-in command or of npm
   glue, the SDK — has no mark and hears at once, as on main (Linux `sh`: `kill -0` of a killed
   child succeeds until its `wait`; declared). A pid cannot tell them apart: on no-COI pid 1 is both the
   program and the terminal's shell. COI Worker children keep their own zombie (ADR-0666), untouched.
   rifty's npm inside a guest's npm process starts its `sh` by `spawn`: a program's own child there (read).
   A `sh` killed while a child of it lives (`dieAlone`) is heard in the same way; its record stays for that child.
2. Zombie = the record with `zombie` set (`process-reap.ts`). `kill(pid[, 0])` answer `ok` through
   the existing `terminationRequested` path of `SignalDelivery.one`; `snapshot()`/`list()` omit it:

   | reader | a zombie there | Linux |
   |---|---|---|
   | `kill(pid[, 0])`, `kill -0`, a second signal | `ok`, nothing runs | same |
   | `ps`/`pgrep` (`readRootProcessSnapshot`), SDK/react/isolate-host process lists | absent; in the root's table of a COI tree listed until its reap: the root learns of an end at the reap (read, not measured) | `<defunct>` until waitpid |
   | `owner-package-state` `isAlone` | alone | — |
   | `owner-child-node-executor` parent check | parent gone (a zombie admits no child) | fork from a zombie impossible |
   | no-COI `children()`/`killChildren` | not listed; `killChildren` reaps them (`reapChildren`), else an `exit()` after a kill left the loop held and the realm written off | gone with the parent |
   | descendant authority (`process.ts` kill, then snapshot) | `kill` true, reaped now | — |
   | the parent's loop (ChildProcess keepalive) | held until the reap | held until `'exit'` |

   No code restores processes from a snapshot (`decodeProcessSnapshot` reads the federation's reply).
3. Reap: a host timer `REAP_AFTER_MS` after the death and not before `REAP_AFTER_TURNS` turns of the
   parent's loop counted from it (§The floor), then runtime-js's delivery: an I/O completion
   of the parent's loop (`queueIoCompletion`).
4. At once (`reapNow`): the host's `ProcessManager.kill` of it (descendant authority), an ancestor's
   end (`terminateDescendants`), a no-COI command's end (`reapChildren`: pid 1 has no record to end).
5. Siblings: each death is an event of its own, `REAP_AFTER_MS` after it, in the order of the deaths;
   its ticks and promise jobs run before the next. An end of a child's own (`exit()`, natural) while its
   parent has zombies waits behind them, each dead earlier. Nothing is brought forward: a sweep
   of all zombies at the first one's reap (libuv `uv__wait_children`) showed a child killed
   2.9 ms after it, or together with a helper's end, as gone before one `setImmediate` (Node: alive),
   and ran two `'exit'` with no tick between. Two killed in one turn: Node's order is a race (younger
   killed first: spawn order 35/50; first and third of three: `three one` 41/50).
   What its code writes after the death goes nowhere; its stdin takes what the parent writes until
   the `'exit'` (Node: 12 one-off writes a microtask after the kill, 7 taken, 5 `EPIPE`, racing the death). A fork's channel ends first, an event before the `'exit'`, its
   pid answering.
6. The dead is heard behind the parent's own signal by host-timer order, no ledger: a parent's
   caught signal is dispatched synchronously (`ProcessSignals.receive`, loop held) or by a host
   timer 0 (same-realm `catchSignal`) armed in the same task before the death
   (`SignalDelivery.tree` runs listeners before ends), ahead of the 3 ms one; a clamp of nested HTML
   timers makes both 4 ms and keeps the order of their start. Not held where the program kills its child first
   and then itself, from nested timers: under the clamp the reap's timer is the earlier one. Chromium, no-COI,
   ×20: `int exit` 19, `exit int` 1 (the signal first: 20; Node 20 and 20). Parity `child-death-order` runs on
   Node's timers, which have no clamp.

### The number

`REAP_AFTER_MS` stands for a reading of the OS (time to die), supplied as a constant. It is the
smallest value with no death seen earlier than Node on a gated row, not Node's median; no value
matches Node on every row. Node 24.16.0, `kill` → `'exit'` (min / median / p90 / max ms):

| machine | child | runs | result |
|---|---|---|---|
| WSL2, 20 cores, CPU 7–18 %, load 4.2–4.5 | idle | 3 × 50 | medians 0.90 / 0.60 / 0.63, p90 1.7–2.1, max 3.89; < 3 ms 149/150 |
| same | `SIGTERM` listener, `exit(4)` | 3 × 50 | medians 1.57 / 1.53 / 1.31, p90 1.7–2.9, max 5.85; < 3 ms 144/150 |
| shared host, load5 19 | idle: no quota / CPUQuota 50 % / 20 % | 50 each | 2.07/4.82/50.3/76.6 · 0.51/2.90/4.66/6.67 · 0.40/2.70/3.66/63.0 |
| same | listener: no quota / 50 % / 20 % | 50 each | 2.06/8.91/52.6/57.4 · 0.81/2.98/4.97/6.57 · 2.02/3.66/5.22/61.8 |

rifty in-process, before the floor (with it the gated chains no longer tell 3 ms from 1: 0 of 180 early at
1 ms; the number stands for the time of a death alone), the 9 gated rows of parity `child-death-event` (Node 20/20 each) and `later` (A
killed, B 2.5 ms later, 4 `setImmediate`: Node `a b chain` 44/50); load5 21–24:

| reap | gated rows: death seen earlier than Node | `later` | side of the error |
|---|---|---|---|
| no number (queue order) | prototype: `flag-imm4`, `forward-imm3`, `reject-imm4`; `ws-three` 0/20 | — | earlier |
| 1 ms | 3 of 45 (×5): `zombie` 2, `reject-imm4` 1 | as Node 5/5 | earlier |
| 2 ms | 3 of 180 (×20): `zombie` 3 (`'exit'` before one `setImmediate`) | `chain a b` 19/20 | earlier |
| 3 ms | 0 of 180 (×20) | `chain a b` 20/20 | later |
| 5 ms | 0 of 45 (×5) | `chain a b` 5/5 | later |
| 10 ms | prototype: 2000-turn chains (`kill` after 2000 `true`, Node `ESRCH`) | — | later |

Chromium, no-COI project command, ×20 (`zombie`, `reject-imm4` / `later`): 3 ms — as Node 20/20 each /
`chain a b` 17/20; 2 ms — 20/20 each / 18/20; main — both red 20/20 / `a b chain` 20/20. With the floor and
one queue of ends, `a01796593b`: 20/20 each / `chain a b` 20/20.

Node's own answer on a row that races the death against the parent's turns is declared as its majority
(`nodeDeclared`): a live comparison would red the gate on Node's minority; no non-blocking parity lane exists
to run them live. Node's minority: 100 runs, load 9 — the death earlier: `forward-imm3` 3, `reject-imm4`
8, the other rows and `child-death-order` 0; 120 runs under quotas (§The floor) — earlier: `flag-imm4` 1,
`forward-imm3` 8, `reject-imm4` 3, later: `timer50` 2. `zombie`, `micro1000` and `tick1000` stay live: 0 of 220.

Seen earlier than Node is the dangerous side (a program finds gone what it just killed and still
expects); later is the safe one. `later` is declared and in no gate: a race on rifty's side too.
Cost: +3 ms to each child killed by a signal, against ~1 ms of Node's on a quiet machine; children
killed together pay it once, one by one and each waited it adds up (20 in a row: +60 ms).

### The floor

A parent kept off its CPU for longer than 3 ms has a ripe timer before its loop has turned once. In-process, before
the floor, one 8-core host: under `CPUQuota` 50 % `zombie` 1/20 and `reject-imm4` 1/20, under 25 %
`reject-imm4` 1/12, with no quota at load 15–31 `flag-imm4` 1/20 saw the death before the chain (Node
under 50 %: 0/12 each): in Node the dying child waits for the same CPU. `REAP_AFTER_TURNS = 5`: the
longest `setImmediate` chain of the gate, 4, and one. Node keeps the `'exit'` behind it as its majority, not
always: `flag-imm4` 219 of 220, `reject-imm4` 209 of 220. The count runs beside the 3 ms, so a loop that
turns adds nothing: `kill` → `'exit'` medians of 3 × 20, load 25, without 3.78 / 3.79 / 3.86 ms, with 3.66 /
3.71 / 3.73. A floor under the time, not in its place: #2160 and #2210 counted turns instead of time.
`child_process-zombie.fault` reds when a gated `child-death-*` chain is longer than the floor less one.

With the floor, WSL2, `CPUQuota` on the test's process, 40 runs a cell, `6e9b7776c0`; load at the start of the
six series 12.5 / 16.1 / 17.3 / 42.9 / 39.3 / 21.4, others' work included. Earlier than Node's majority / later / as it:

| row | rifty 100 % | Node 100 % | rifty 50 % | Node 50 % | rifty 25 % | Node 25 % |
|---|---|---|---|---|---|---|
| `zombie`, `micro1000`, `tick1000`, `imm1`, `clean`, each | 0/0/40 | 0/0/40 | 0/0/40 | 0/0/40 | 0/0/40 | 0/0/40 |
| `flag-imm4` | 0/0/40 | 1/0/39 | 0/0/40 | 0/0/40 | 0/0/40 | 0/0/40 |
| `forward-imm3` | 0/0/40 | 7/0/33 | 0/0/40 | 1/0/39 | 0/0/40 | 0/0/40 |
| `reject-imm4` | 0/0/40 | 1/0/39 | 0/0/40 | 2/0/38 | 0/0/40 | 0/0/40 |
| `timer50` | 0/0/40 | 0/0/40 | 0/1/39 | 0/1/39 | 0/3/37 | 0/1/39 |

rifty earlier than Node: 0 of 840 (the seven rows that can show it). `timer50` is rifty's own race too, on the
safe side: a parent starved for 50 ms hears the timer first, 4 of 120. The gate's row has a 500 ms timer since:
it still reds on a death heard late or never, not on a starved runner.

## Alternatives

- Reap as the next task / when the parent's jobs end: killed — a second `setImmediate` overtakes it;
  "after the listener's jobs" is #2210's delay, Node has none (timer 50 ms, a helper, busy listener).
- A per-pid ledger of signals still to dispatch (prototype `dispatching`): killed — redundant by
  host-timer order (6); its count outlives a dropped dispatch (a loop that ends unread, a cleared
  timer), and the no-COI `riftyProcess` pid is reused across commands: one stuck count holds every
  later command's reaps.
- A registry of programs looked up by the parent's pid: killed — pid 1 (above), and it only grows.
- Zombies for children of any table record (pid 1, shell jobs, `sh`): killed — host glue has no loop
  to order against; the terminal's and kernel's tests of the host's tree keep their synchronous contract.
- Differs from ADR-0445's killed "late rejection by a fixed delay": that delay guessed an order the
  browser's queue holds; here Node's order is real time, and the constant stands for an OS reading.

## Consequences

- `kill(pid[, 0])` answers a just-killed child until its `'exit'`, as Node; a second signal is taken.
- Existing expectations changed with Node parity: `child_process-exit-hook` (1); kernel's untouched.
- ADR-0347 stands: `ProcessManager.kill` of a zombie is `true` and reaps it now.
- Declared, by the floor: a parent whose turns take T hears no sooner than 5 T, after a 50 ms timer too: turns of
  15 ms, Node and main `exit timer50` (10/10 each), rifty `timer50 exit` (10/10); of 5 and 9 ms as Node.
- Declared: `ps` omits a zombie (Linux `<defunct>`); `later` (above); a parent busy for 10 ms after the
  kill, from a timer's callback, then 2 `setImmediate`: Node and main `exit imm1 imm2` (20/20, 10/10), rifty
  `imm1 imm2 exit` (10/10), with the floor too. Not mended by a reap of the ripe ahead of the immediates:
  `ChildProcess#kill` sends in a microtask, after that work, and the floor asks for the turns.
- Not covered: a parent whose loop nothing holds (unref'd children) reads a caught signal only if it
  goes on, possibly after the reap; a child started after a kill in-process prints before the
  killed one is heard (Node: a start outlasts a death).
