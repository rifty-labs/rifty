---
area: runtime-js
status: draft
title: "A signal ends a Worker child inside the sender's call; Node's child ends on a later loop turn"
created: 2026-12-23
why: "`c.kill()`, then `c.disconnect()` a tick or a promise later: `'error'` `ERR_IPC_DISCONNECTED`, which without a listener ends the parent"
sources: [PR-1054, docs/public/compat/process.md]
code: [packages/kernel/src/worker-process.ts, packages/runtime-js/src/builtins/child_process-child.ts]
---

## Context

PR #1054 review, Node v24.16.0 against a physical Worker child (parity `child-worker`), in the child's
first `'message'`:

| Program | Node | rifty |
|---|---|---|
| `c.kill(); process.nextTick(() => c.disconnect())`, same after `process.kill(c.pid)`, an `AbortSignal` | `disconnect`, `exit` | `'error'` `ERR_IPC_DISCONNECTED`, `disconnect`, `exit` |
| `c.kill(); process.nextTick(() => c.send('z', cb))` | `true` | `false`, `ERR_IPC_CHANNEL_CLOSED` |
| `c.kill(); c.on('disconnect', () => process.kill(c.pid, 0))` | `true` | `ESRCH` |

Cause: with no output in flight `WorkerHandle._finishTerminal` runs inside `kill()`: channel end, pipe
EOF, `'exit'` and the PID's retirement, all before it returns. `ChildProcess` moves the channel's end
one tick and `'exit'` two turns, no further: the pipes' `'end'` is already on its way.

## Next

Owner kernel + runtime-js. A signalled Worker's end as a host turn of its own (`_scheduleTerminalFinish`)
gave Node's order in the first row (the other two not tried), and broke 10 kernel tests; some need the
physical stop inside the call: an ending realm has no later turn. So split the two: stop at once, report on the next turn.
RED first: the rows above in `child_process/ipc-delivery`.
