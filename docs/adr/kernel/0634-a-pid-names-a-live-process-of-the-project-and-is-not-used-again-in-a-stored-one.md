# ADR 0634: A pid names a live process of the project, and is not used again in a stored one

Status: Accepted
Date: 2026-12-23

> TL;DR: `process.kill` is kill(2) over the owner's process table; the owner starts that table's pids from the clock, so a number a stored project kept names no process of a later session (limits: Consequences)

## Context

Programs keep pids on disk: Vite 8.4.1 a lock in `node_modules/.vite/lock`, daemons a pidfile. They
ask `process.kill(pid, 0)` and take `ESRCH` for "gone". rifty threw `NotImplementedError` there, so a
stopped dev server blocked the next. An `ESRCH` alone is not enough: pids counted from 2 in every
session, the project outlives the page, and after a reload another process soon has the stored number.
Vite tells the two apart by `/proc/<pid>/stat`, on Linux only when it can read it; rifty has no `/proc`.

## Decision

1. `process.kill(pid, signal)` asks the realm that owns the table (`process.signal` RPC from a nested
   realm): `ESRCH` for no such process, `EPERM` for the host and the processes it runs for itself
   (`hostOwned`), else the signal is delivered. `ChildProcess.kill` has its child's handle: no lookup in
   the table, the same delivery.
2. Delivery is Node's: the listener runs, else the default action, which ends the process with its
   descendants. A process publishes the set of signals it listens for on its control port, before the
   output and messages that follow. So the owner ends a busy process that has no listener, and never
   ends one that has, but for SIGKILL. A signal taken as caught stays caught: a listener that goes before
   its turn leaves nothing to run, as in libuv.
3. `ProcessManager.startPidsAt(now)`: the first pid is the count of 100 ms ticks since 2026-01-01, in
   the int32 range from 2. The Workbench owner calls it once at its start. Every later number is one
   more. The host stays pid 1.
4. What a Worker cannot do throws by name: stop signals, real-time signals, process groups.

Rejected:

- A counter stored with the project: a write to durable storage per process, lost with a tab that ends
  before the write, and a second store to keep in step with a copied or restored project.
- `/proc/<pid>/stat` with a start time: Vite reads it, a pidfile's reader does not.
- Random pids: a repeat is unlikely, not excluded, and `ps` loses its order.

## Consequences

- Pids are 8 to 10 digits; `ps` widens its columns.
- The guarantee needs fewer than 10 process starts a second on average over a session, and a clock
  that is not set back past an earlier session. The range repeats after 6.8 years.
- A terminal's Ctrl-C, a stop and a closed tab use the same delivery: ADR-0651.

## Amendments

- 2026-12-24: a program without a Worker (`sh`) dies of a signal alone (`SpawnOptions.childrenOutlive`):
  the realm that started it started them too, and has their handles; their Workers are the host's
  (ADR-0666), or that realm's own without COI. Its `'exit'` comes at once, its `'close'` with its last
  child's output, and its record stays till then, so what ends the tree still finds them.
  `tree-kill` signals `sh` before its children's listeners end, or before the children themselves. A
  node process still ends its descendants: theirs end with its Worker (of a terminal's signal it
  waits for those that listen: ADR-0651). After `exec` in a `-c` line, whose program is a process of
  its own here, `sh` passes each signal to it and ends as it did.
