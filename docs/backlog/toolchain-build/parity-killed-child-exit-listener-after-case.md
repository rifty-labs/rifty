---
area: toolchain-build
status: draft
title: The exit listener of a child an in-realm parity case left alive still runs once after that case, and a timer it arms fires in the next case
created: 2026-12-31
why: the case's end kills the child (G15), but its parent's `'exit'` listener runs after the case's console and timer globals are the host's again, so what it prints reaches the host console and a timer it arms runs inside the next case
sources: [tools/node-parity-runner/src/case-bounds.ts]
code: [tools/node-parity-runner/src/case-bounds.ts, tools/node-parity-runner/src/run-in-rifty.ts]
---

## Context

Found while fixing audit G15 (a same-realm child outlives its drain-capped case), 2026-12-31, Node v24.16.0, Linux.
`captureCaseWork`'s step SIGKILLs the processes the case left alive. The killed child's `'exit'` reaches its
parent's listener in a microtask after that step: the case's `installConsole` and `installCaseTimerGlobals` are
already undone, so the listener's `console.log` goes to the host console and its `setTimeout` is the host's,
outside `clearTimersSince`.

Two in-realm `runInRifty` calls in one process; the first spawns `node child.cjs` (`setTimeout(() =>
console.log('child line'), 1250)`, stdio piped) and listens `child.on('exit', (c, s) => { console.log('from old
exit', c, s); <onExit> })`, the default 1000 ms drain cap reds it; the second is `setTimeout(() =>
console.log('next fully ran'), 700)`.

| `<onExit>` | After the G15 fix | `main` 5dcae5351a, run |
|---|---|---|
| `setTimeout(() => console.log('from old timer'), 300)` | host console `from old exit null SIGKILL`; next `"from old timer\nnext fully ran\n"` | next `"from old child\nfrom old exit 0 null\n"` after 273 ms |
| re-spawn the child once | host console `from old exit null SIGKILL`, `from old exit 1 null` (the case's store is gone); next `"next fully ran\n"` | next `"from old child\nfrom old exit 0 null\nfrom old exit 1 null\n"` after 296 ms |

On `main` the same listener ran inside the next case (rows above, by run). The CLI (`pnpm test:parity`) has no
case of this shape: the 7 in-realm `cases/child_process/` cases leave no live child.

Dedup: no item names a killed child's exit listener or `captureCaseWork` (grep over `docs/backlog`, `traps.md`);
`parity-verdict-shares-case-process` is the runner's verdict and exit, another boundary; no declined concept.

## Next

Owner toolchain-build (parity runner). Trigger: a case whose parent listens on a child it leaves alive at a
red, or a change that gives in-realm cases a process of their own.
