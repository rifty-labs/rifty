---
area: runtime-js
status: draft
title: A same-realm child whose fd 1 or 2 is the terminal says it is no TTY
created: 2026-12-31
why: on the same-realm route a node child on its parent's terminal gets `tty.isatty(fd)` and `process.stdout.isTTY` false while its `fs.fstat` of that fd is the terminal
code: [packages/runtime-js/src/builtins/child_process-exec.ts, packages/runtime-js/src/builtins/child_process.ts, packages/runtime-js/src/builtins/child_process-terminal.ts, packages/runtime-js/src/builtins/child_process-worker.ts, packages/runtime-js/src/builtins/process.ts]
---

## Context

Found while fixing B08 (same-realm child `fs.fstat(1|2)`). The Worker route hands the child a TTY
bootstrap (`childTerminalOf` → `stdoutIsTTY`/`stderrIsTTY`, applied in `process.ts`); the
same-realm child's streams are `makeStdioWriter(…, false, { cols: 80, rows: 24 })` in `execScript`,
whatever its terminal. Since B08 its `fs.fstat` of such an fd is the terminal (`childOutputs`).

Probe (a vitest file in `packages/runtime-js/src/builtins/`, B08 branch, `npx vitest run <file>`;
a host program's terminal through `withChildParent`, as `child_process-under.ts` gives it):

```ts
import './index.ts';
import { spawn } from './child_process.ts';
import { withChildParent } from './child_process-worker.ts';
import { readFileSync, writeFileSync } from './fs.ts';
import { NO_TERMINAL } from './node-entry-runtime-config.ts';
writeFileSync('/p.js', "const fs=require('fs');fs.writeFileSync('/o', JSON.stringify([require('tty').isatty(1), process.stdout.isTTY, process.stdout.columns, fs.fstatSync(1).isCharacterDevice()]))");
const child = withChildParent(7, () => spawn('node', ['/p.js'], { stdio: ['ignore', 'inherit', 'inherit'] }),
  { bootstrap: { ...NO_TERMINAL, stdoutIsTTY: true } });
await new Promise((r) => child.on('close', r));
String(readFileSync('/o', 'utf8')); // '[false,false,null,true]'
```

Neither Node's child on a terminal nor rifty's Worker child were probed here (no PTY); first
step is that oracle (`tty-keys`/`tty-resize` runner kinds run Node under a PTY).
Related: `terminal/open-controlling-tty` (a same-realm child's `isatty(1)` after an await is the
parent's), `runtime-js/stdin-istty-false-not-undefined` (`isTTY` `false` where Node has none).

Fault: `sibling-drift` (Worker and same-realm twins of one child launch).

Dedup: `docs/backlog` (`child_process-exec.ts` + tty/terminal/isTTY), `traps.md`, ADR §Declined:
the two related items above, neither this one.

## Question

Is a same-realm child on a terminal reachable by a user: a generic `createSandbox` (no toolchain)
with a terminal, or a host program (`child_process-under.ts`) there starting `node` on it? If not,
the route needs only its compat line; if so, which TTY surface the child gets (size, raw mode, resize).
