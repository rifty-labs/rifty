# ADR 0749: A child's death of a signal reaches its parent as an event of its own: a zombie until then

Status: Proposed
Date: 2027-01

> TL;DR: a same-realm child killed by a signal dies now and is reaped `REAP_AFTER_MS = 3` ms later as
> an event of its parent's loop; until then it is a zombie: in the table, `kill` answers, `ps` omits it.

## Context

Same-realm and no-COI children: death, the parent's `'exit'` and the end of the pid were one
synchronous `settle` inside `kill()`. `process.kill(pid, 0)` right after a kill was `ESRCH`, the
`'exit'` ran among the sender's microtasks (parity `child_process/child-death-event`, red on main).
Node: the child dies in the OS's time, SIGCHLD is read by a later poll; microtask and `nextTick`
chains of any depth come first (by construction), so do a few `setImmediate` turns; a 50 ms timer
comes after. COI Worker children (ADR-0666) have a zombie already; B13(a) Stop to children needs one.

## Decision

1. `settle` splits: death now (descendants, `abort`), reap later (codes, `'exit'`/`'close'`,
   retire). Deferred only for a death of a signal (`terminate`) whose parent is a program of this
   realm with a loop (a table record, or a runtime-js Node process not exiting) and not ending.
   Host glue (pid 1 of Workbench, a kernel test) hears at once, as before.
2. Zombie = the record with `zombie` set (`process-reap.ts`). `kill(pid[, 0])` answer `ok` through
   the existing `terminationRequested` path of `SignalDelivery.one`; `snapshot()`/`list()` omit it:

   | reader | a zombie there | Linux |
   |---|---|---|
   | `kill(pid[, 0])`, `kill -0`, a second signal | `ok`, nothing runs | same |
   | `ps`/`pgrep` (`readRootProcessSnapshot`), SDK/react/isolate-host process lists | absent | `<defunct>` until waitpid |
   | `owner-package-state` `isAlone` | alone | — |
   | `owner-child-node-executor` parent check | parent gone (a zombie admits no child) | fork from a zombie impossible |
   | no-COI `children()`/`killChildren` | not listed; its own reap (3 ms) ends it; the command waits via the child's keepalive | parent waits for SIGCHLD |
   | descendant authority (`process.ts` kill, then snapshot) | `kill` true, reaped now | — |
   | the parent's loop (ChildProcess keepalive) | held until the reap | held until `'exit'` |

   No code restores processes from a snapshot (`decodeProcessSnapshot` reads the federation's reply).
3. Reap: a host timer `REAP_AFTER_MS` after the death, then runtime-js's delivery: an I/O completion
   of the parent's loop (`queueIoCompletion`), or at once in an exiting process.
4. At once (`reapNow`): the host's `ProcessManager.kill` of it (no-COI command end, descendant
   authority), an ancestor's end (`terminateDescendants`), a parent that ends.
5. Siblings (libuv `uv__wait_children`): a parent that hears a child's end of its own first hears
   each of its zombies (dead earlier); a zombie's reap hears the others with it in spawn order.
   A zombie's guest `'exit'` is not deferred again (it is no longer inside the sender's call).
6. The dead is heard behind the parent's own signal by host-timer order, no ledger: a parent's
   caught signal is dispatched synchronously (`ProcessSignals.receive`, loop held) or by a host
   timer 0 (same-realm `catchSignal`) armed in the same task before the death
   (`SignalDelivery.tree` runs listeners before ends). Host timers fire by timeout then start order:
   HTML timers (a clamp of nesting ≥ 5 makes both 4 ms; the earlier-started fires first), libuv.

### The number

`REAP_AFTER_MS` is a reading of the OS (time to die), supplied as a constant; no value matches Node on
every row. Node 24.16.0, `kill` → `'exit'` ×50 (load5 19, not a quiet machine; min / median / p90 ms):

| child | no quota | CPUQuota 50% | CPUQuota 20% |
|---|---|---|---|
| idle | 2.07 / 4.82 / 50.3 | 0.51 / 2.90 / 4.66 | 0.40 / 2.70 / 3.66 |
| `SIGTERM` listener, `exit(4)` | 2.06 / 8.91 / 52.6 | 0.81 / 2.98 / 4.97 | 2.02 / 3.66 / 5.22 |

Ctrl-C to a group (prototype, 6800 runs): parent's `'exit'` 0.04–12 ms after its listener, median
2–3 ms. rifty in-process, parity rows of `child-death-event` (Node 20/20 each) and `later` (A killed,
B 2.5 ms later, 4 turns: Node `a b chain` 44/50):

| reap | 9 gated rows as Node | `later` | side of the error |
|---|---|---|---|
| no number (queue order) | prototype: breaks `flag-imm4`, `forward-imm3`, `reject-imm4`; `ws-three` 0/20 | — | earlier |
| 1 ms | no: `zombie` 3/5 (`'exit'` before one `setImmediate`), `reject-imm4` 4/5 | as Node 5/5 | earlier (dangerous: gone while the program expects it) |
| 2 ms | 5/5 each | `chain a b` 4/5 | later |
| 3 ms | 5/5 each | `chain a b` 5/5 | later |
| 5 ms | 5/5 each | `chain a b` 5/5 | later |
| 10 ms | prototype: breaks 2000-turn chains (`kill` after 2000 `true`, Node `ESRCH`) | — | later |

3 ms: the gated rows, the prototype's chains, `ws-three` (20/20, Node 16/20) and blocker rows; errs
only late. `later` stays a declared row (`nodeDeclared`, rifty's `chain a b`).
Costs: +3 ms to each death of a signal (children killed together: once; one by one, each waited:
+3 ms each).

## Alternatives

- Reap as the next task / when the parent's jobs end: killed — a second `setImmediate` overtakes it;
  "after the listener's jobs" is #2210's delay, Node has none (timer 50 ms, a helper, busy listener).
- A per-pid ledger of signals still to dispatch (prototype `dispatching`): killed — redundant by
  host-timer order (6); its count outlives a dropped dispatch (a loop that ends unread, a cleared
  timer), and the no-COI `riftyProcess` pid is reused across commands: one stuck count holds every
  later command's reaps.
- Zombies for children of pid 1 too (prototype): killed — host glue has no loop to order against;
  kernel tests of the host's tree keep their synchronous contract.
- Differs from ADR-0445's killed "late rejection by a fixed delay": that delay guessed an order the
  browser's queue holds; here Node's order is real time, and the constant stands for an OS reading.

## Consequences

- `kill(pid[, 0])` answers a just-killed child until its `'exit'`, as Node; a second signal is taken.
- Existing expectations changed with Node parity: `process-signals.fault` (2), `child_process-exit-hook` (1).
- ADR-0347 stands: `ProcessManager.kill` of a zombie is `true` and reaps it now.
- Declared: `ps` omits a zombie (Linux `<defunct>`); `later` (above).
- Not covered: a parent whose loop nothing holds (unref'd children) reads a caught signal only if it
  goes on, possibly after the reap; a child started after a kill in-process prints before the
  killed one is heard (Node: a start outlasts a death).
