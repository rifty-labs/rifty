---
area: kernel
status: draft
title: A thread that dies outside the guest's own fatal path gives its creator no `'error'`
created: 2026-12-07
why: its creator sees `'exit'` 1 alone; Node reports why the thread died
sources: [issue 565, probe run 47741276485, packages/kernel/src/process-manager.ts, docs/adr/kernel/0647-a-worker-threads-worker-is-created-and-served-by-the-realm-that-serves-its-creator-s-ring.md]
code: [packages/kernel/src/worker-process.ts, packages/kernel/src/hosted-worker.ts]
---

## Context

Such an end also SIGTERMed the parent's other threads and children until #1240 (the shared pid; kernel
row «a thread that fails takes no sibling with it»). A Worker the host cannot construct gives `'error'` since.

Without `'error'`, no guest path found: `_failStdioProtocol` (stdio protocol fault),
`_workerError` when the thread's control port is already closed (`fatalToParent` returns
null), `record.fail`; also, by reading, not run: a thread whose bootstrap fails before its
realm trap is installed (module load, init) and a crashed or out-of-memory browser Worker (Node:
`ERR_WORKER_INIT_FAILED` / `ERR_WORKER_OUT_OF_MEMORY` as `'error'`) — each ends with `'exit'` 1
and no `'error'`. Attempted: the node-file rows above; none reaches these.

Guest path (#622 review r4 by reading; run 2026-12-24 in Chromium, COI, main `cd5678e83`, 5 of 5, and
after #1240, 10 of 10: `'exit'` 1, no `'error'`, the stack on stderr; Node v24.16.0, 3 of 3: `'error'`, `'exit'` 0): a thread's `process.on('exit', () => { throw … })`
on its natural exit — `beginNatural()`'s emit throws a plain Error out of the bootstrap into
worker-entry's catch (stderr, status 1), never `fatalToParent`; Node: `'error'`, then `'exit'` 0.
An `'exit'` listener's rejection is Node's since PR #1444. Also by reading: a guest
getter calling `process.exit(n)` while the serializer reads it — rifty's catch keeps serializing and
posts an `'error'` after the exit request (Node: exit n, no `'error'`).

Open question (#622 review): a thread whose control port is closed can neither post its
`'error'` nor request its exit (`#requestSelfExit` throws), so it never ends. No guest path sets
`#controlClosed` since #622 (a message's clone throw keeps the port); should a closed control
still end the thread (`self.close()`, the parent's `'exit'`), so a future path cannot hang it?

Compat: process.md, kernel-path Worker `'error'` row (the `'exit'` listener's throw). The failure path itself has
no guest-observable row today.
