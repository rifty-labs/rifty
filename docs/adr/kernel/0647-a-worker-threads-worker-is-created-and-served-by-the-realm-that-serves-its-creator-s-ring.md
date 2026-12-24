# ADR 0647: A worker_threads Worker is created and served by the realm that serves its creator's ring

Status: Accepted
Date: 2026-12-23

> TL;DR: `new Worker()` hands the thread's whole init up in the same call; the realm that answers the
> creator's sync requests constructs the Web Worker, answers its sync requests and ends it.

## Context

The thread was a Web Worker nested in its creator. Chromium 148 neither starts a nested Worker nor
delivers its first messages while the creator's thread is blocked, and the creator answered the
thread's sync `fs`. So a creator in `Atomics.wait` (JS or wasm) was never woken: rows
`worker-threads-wait-*`, `@tailwindcss/oxide` (emnapi thread pool) hung on any tree it scans in
parallel. `execSync` children never had this: the realm that serves the ring starts them.

Creating the nested Worker inside the constructor is not enough: it still starts only when the
creator yields, and its `fs` still needs the creator.

## Decision

1. Host = the realm that serves the creator's ring: the Workbench owner for a terminal program, its
   threads and theirs; the parent for a `spawn` child. A realm nobody serves keeps its own threads.
2. The creator builds everything (ring, ports, bootstrap) and posts it as one frame with the
   kernel's attestation on its own Worker channel, inside `new Worker()`. The host constructs the
   Worker, serves its ring, relays its exit and error frames. Messages and stdio stay direct ports
   between creator and thread; the `ProcessHandle` stays the creator's.
3. The host settles what it is asked to trust: `pid`/`ppid` are the creator's (a thread is its
   process), `relayed` (ADR-0631) is the host's.
4. End: `terminate()` and a finished thread are one sync call creator → host (`worker-thread.end`):
   the host ends the Worker, frees what it held (SQLite locks, ports, queued writes), then answers, as
   when the creator owned the Worker. As a message (until 2026-12-24) "database is locked" could
   outlive `await terminate()` by 40–130 ms. Not a later promise instead: without `await` the thread
   would still hold and run. Cost: a busy host holds the call, as it holds the creator's `fs`; an owner
   that waits for a SQLite lock serves it meanwhile. The creator's own end,
   whatever its cause, ends its threads at the host with it, theirs included; a request that arrives
   after that starts nothing. A thread that ends itself (`exit()`, a throw, a drained loop) says so to
   the host too, which ends the threads it started: its creator may be blocked and not relay it. After that it asks
   for no Worker: work queued before its end may still run. No termination notice crosses a guest
   realm (ADR-0548): a thread ended in an `'exit'` listener is ended then, not released to the
   realm's end.
5. The host keeps an unpublished process record of the thread with a second control port into its
   realm: the root signals, ends and hears the ports of processes the thread spawned.
6. A host that cannot construct the Worker answers with the reason: the creator gets `'error'`, then
   `'exit'` 1, as from its own constructor before, its other threads untouched. Node throws from
   `new Worker()`; a creator that waits without a bound is not told.
7. A thread's launch carries the project's roots, as its host serves physical paths. The dev server's
   realm is no node entry and maps paths in its own relay, so it configures its threads' roots.

## Consequences

- Cost, 30 alternated pairs against main (Chromium 148, dev server, load 80–90): constructor
  0.3 → 1.0 ms; time to the first message not separable (median pair −28 ms, quartiles ±500 ms).
- A thread's `fs` is answered by the owner directly, not relayed by a busy creator, and it shares the
  ESM transform store (ADR-0631): pnpm's threads no longer transform worker.js each.
- `spawn` children are still nested in their guest parent; a child whose parent is blocked (`execSync`,
  a wait for a SQLite lock) starts its threads when the parent yields, like the child itself, and the end of a thread, asked for or its own,
  blocks the child until then, as its sync `fs` does
  (`backlog/kernel/spawn-child-waits-for-a-blocked-parent`). ADR-0548 still covers those children.
- A parent that kills a `spawn` child with starting threads and lets its loop drain now keeps its realm
  as often as with a child without threads (47 of 160, main 1 of 160; with `process.exit()` both trees
  do, 38 and 42 of 45): the drop of `backlog/kernel/nested-worker-notice-drop-residuals`, cured only
  by hosting `spawn` children the same way.
- Chromium runs a busy realm up to ~2 s past `terminate()`, wherever it is nested
  (`backlog/kernel/busy-thread-runs-after-terminate`).
- no-COI: no `worker_threads` Workers, unchanged.
- Kill condition: Chromium starts a nested Worker, and serves its messages, while its creator blocks.
  Standalone repro: `docs/backlog/kernel/reference/nested-worker-start-blocked-parent.mjs`.
