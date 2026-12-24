---
area: runtime-js
status: draft
title: "A killed fork's pipes end before its channel; Node reads the channel first"
created: 2026-12-23
why: "a listener of `child.stdout`'s `'end'` sees `child.connected` true; `process.kill(pid, 0)` in `'disconnect'` is `ESRCH`"
sources: [PR-1054, docs/public/compat/process.md]
code: [packages/kernel/src/worker-process.ts, packages/runtime-js/src/builtins/child_process-child.ts]
---

## Context

PR #1054 review, Node v24.16.0 against a physical Worker child (parity `child-worker`), the parent
kills it in its first `'message'`:

| Program | Node | rifty |
|---|---|---|
| `c.stdout.on('end', () => log(c.connected))` | `false` | `true` (same-realm: after any end of the child) |
| `c.kill(); await null; c.disconnect()` | `disconnect`, `exit` | the same, then `'close'` once the pipes ended |
| `c.kill(); c.on('disconnect', () => process.kill(c.pid, 0))` | `true` | `ESRCH` |

Cause: with no output in flight `WorkerHandle._finishTerminal` runs inside `kill()`: pipe EOF and the
PID's retirement come before it returns. `ChildProcess` reads the channel's end a host turn later, for
the sender's ticks and promises, and keeps `'close'` when a disconnect meets an ended child.

## Next

Owner kernel + runtime-js, after #1090. A signalled Worker's whole end as a host turn of its own
(`_scheduleTerminalFinish`) broke 10 kernel tests; some need the physical stop inside the call: an ending
realm has no later turn. So split the two: stop at once, report on the next turn. RED first: the rows above.
