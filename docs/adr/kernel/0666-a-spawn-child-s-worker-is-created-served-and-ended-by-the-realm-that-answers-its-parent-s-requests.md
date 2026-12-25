# ADR 0666: A spawn child's Worker is created, served and ended by the realm that answers its parent's requests

Status: Accepted
Date: 2026-12-24

> TL;DR: no guest realm holds a Worker. A `spawn` child is hosted as a `worker_threads` Worker is
> (ADR-0647), so it starts, reads and takes a signal while its parent is blocked and is always gone
> with it; what relayed requests, signals and ends through guest realms is deleted.

## Context

An async child was a Web Worker nested in its guest parent, which had to be free for it to start, to
read a file and to get a signal, and whose own end could keep the child's thread, its own and every
ancestor's until reload (Chromium drops a nested Worker's termination notice, ADR-0548). Each cure so
far narrowed that window: `cascade` on kill frames, `release()`, the realm exit mark, a parked leaf,
`exit()` that unwinds once a Worker existed. #1240's review still counted 48 of 160 left after a
kill, 38 of 45 after `process.exit()`.

## Decision

1. Host = the realm that answers the parent's ring (the Workbench owner; a page for a kernel used
   alone). It constructs the Worker from the init the parent built, in the spawning call, under the pid
   its ledger reserved, answers its ring and ends it. The parent keeps the `ChildProcess`: exit code,
   fd 1/2 and IPC are direct ports.
2. A signal is the host's: it terminates the Worker, or posts to the child's control port if the child
   caught it (`process.caught-signals`, a sync request, so the mask is there before the listener's
   code goes on). The parent is told and settles the child, as wait(2): until then the pid is taken.
   A signal it sends itself goes the same way. A signal that ends it is its end from then on: the output
   state has it before the host ends anything the child started, and an exit or an uncaught error it
   still reports (a wrapper's, with its child) does not count.
3. fd 0: the pipe is the host's, filled by the parent's frames. A write completes in its call while the
   parent has room: 128 KiB sent and not yet in the pipe, and 64 KiB in it. As in Node, the end goes in
   a later turn of the parent's loop, and at once on `destroy()` and for `'ignore'`. A terminal behind it is read
   on the child's demand only.
4. A process says its own end to the host (an uncaught error of its Worker says it too), which ends its
   Worker and those it had started, children and threads, then: what it held (a SQLite lock) is free though its parent is blocked. A thread's child
   ends with the thread (`backlog/kernel/process-started-by-a-thread-ends-with-it`). The host's last frame
   to the parent says the Worker is gone. The report of an uncaught error comes that way, the exit on a
   direct port: the child marks the output state, and the parent's end of it waits for that frame.
5. What a thread of the child writes to fd 1/2 (`kernel.process-output`) goes from the host to the parent
   with its place among the child's own writes, and the thread goes on. The output state counts such
   writes: the parent shows no later write, and no end, before each has come.
6. Gone: requests relayed by guest realms (fs, SQLite, ESM store, signals, ports), forwarded routes in
   the process table, `cascade`, `release()`, the exit mark, the parked leaf, `relayed`. `exit()` blocks
   whatever Workers the process had. Commands the host serves in a guest's own realm (`git`, …) stay in
   that realm's table; the host reaches them by the control port. A child's listening notice still goes through its
   parent.
7. no-COI has no ring and no host: its children stay nested in their parent
   (`backlog/kernel/nested-worker-notice-drop-residuals`).

Rejected: a proxy process per child in the parent realm with the Worker in the host (two owners of one
end); moving `ChildProcess` stdio through the host (each chunk a second hop, nothing gained).

## Consequences

- Every realm asks the owner directly at any depth: ADR-0631's store serves children too.
- Proof: `tests/browser-unit/spawn-host.spec.ts`, kernel `hosted-worker.fault`.
- Kill condition: as ADR-0647.

## Corrections

- 2026-12-24 (ADR-0673): §Decision 7 no longer holds: the owner hosts no-COI children, which stay
  outside a guest realm too.
