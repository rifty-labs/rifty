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
   the existing `terminationRequested` path of `SignalDelivery.one`; `snapshot()`/`list()` omit it
   (their readers — `ps`, SDK process lists, `isAlone`, no-COI `children()` — ask for the living;
   Linux `ps` shows `<defunct>`).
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

`REAP_AFTER_MS` is a reading of the OS (time to die), supplied as a constant. Node 24.16.0, Ctrl-C to
a group: the parent's `'exit'` 0.04–12 ms after its listener, median 2–3 ms; a plain `kill` of an
idle child: 0.6–0.8 ms (`exit-hook` probe, 20 runs). rifty is deterministic: it gives Node's most
frequent outcome where that outcome is ordered by more than 3 ms, not Node's tails.

| reap | prototype chain/supervisor/blocker rows vs Node (×20) |
|---|---|
| no number (queue order only) | breaks ≥ 2 `setImmediate` before the listener's decision (`flag-imm4`, `forward-imm3`, `reject-imm4`), `ws-three` 0/20 |
| 1 ms | all as Node; `ws-three` 17/20 (Node 16/20) |
| 3 ms | all as Node; `ws-three` 20/20 |
| 10 ms | breaks the far side: 2000-turn chains (`kill` after 2000: `true`, Node `ESRCH`) |

Costs: +3 ms to each death of a signal (children killed together: once; one by one, each waited:
+3 ms each); a parent hears a death later than Node where Node's death is faster than 3 ms and
something else of the parent is ordered against it within that time.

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
- Not covered: a parent whose loop nothing holds (unref'd children) reads a caught signal only if it
  goes on, possibly after the reap; a child started after a kill in-process prints before the
  killed one is heard (Node: a start outlasts a death).
