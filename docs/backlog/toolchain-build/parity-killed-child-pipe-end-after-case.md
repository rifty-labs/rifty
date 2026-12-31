---
area: toolchain-build
status: draft
title: A listener on the pipe of a child an in-realm parity case left alive still runs once after that case, and a timer it arms fires in the next case
created: 2026-12-31
why: the case's end kills the child (G15), which ends its stdout and stderr; the parent's listener runs with the host's console and timers, so a timer it arms prints in the next case and a throw is the runner's own uncaught exception
sources: [tools/node-parity-runner/src/case-bounds.ts]
code: [tools/node-parity-runner/src/case-bounds.ts, packages/runtime-js/src/builtins/child_process-exec.ts]
---

## Context

Found while fixing audit G15 (a same-realm child outlives its drain-capped case), 2026-12-31, measured
2027-01-01, Node v24.16.0, Linux. `captureCaseWork`'s step drops the listeners of the handles of the processes
the case left alive, then SIGKILLs them: `'disconnect'`, `'exit'`, `'close'` and an `execFile` callback do not
run. The child's abort still pushes EOF into the parent's `stdout`/`stderr` (`closeStreams`), and their `'end'`
and `'close'` come after the case's `installConsole` and `installCaseTimerGlobals` are undone.

Two in-realm `runInRifty` calls in one process; the first, `drainCapMs: 200`, is
`spawn('node', ['/project/child.cjs']).stdout.resume().on('end', <onEnd>)` and reds at the cap; the second is
`setTimeout(() => console.log('next fully ran'), 100)`. "Silent" child: `setInterval(() => {}, 50)`; "ending"
child: `setTimeout(() => {}, 260)`. Before = nothing is killed, as on `main` 5dcae5351a.

| `<onEnd>` | After, either child | Before, ending child | Before, silent child |
|---|---|---|---|
| `console.log('OLD end')` | host console; next `"next fully ran\n"` | next `"OLD end\n"` | next `"next fully ran\n"` |
| `setTimeout(() => console.log('OLD timer'), 30)` | next `"OLD timer\nnext fully ran\n"` | next `"OLD timer\n"` | next `"next fully ran\n"` |
| `throw new Error('OLD throw')` | host `uncaughtException`; next `"next fully ran\n"` | host `uncaughtException`; next `""` | next `"next fully ran\n"` |

So a silent child with such a listener reds the next case where it did not before. No case has this shape: the 7
in-realm `cases/child_process/` cases leave no live child.

Dedup: no item, trap or declined concept names a killed child's pipe or `captureCaseWork` (grep over
`docs/backlog`, `traps.md`, `docs/adr/README.md`); `parity-verdict-shares-case-process` is the runner's verdict and
exit, `fork-kill-pipes-end-before-channel` the product's order of events.

## Next

Owner toolchain-build (parity runner). Trigger: a case that listens on a pipe of a child it leaves alive, or a
change that gives in-realm cases a process of their own.
