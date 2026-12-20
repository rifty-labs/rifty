---
area: runtime-js
status: draft
title: "`stdio: 'inherit'` reads the guest's `process.stdin` getter, where Node passes fd 0"
created: 2026-12-18
why: A program that redefines `process.stdin` and then spawns with `stdio: 'inherit'` throws from its own getter in rifty (unit level), or, by code reading, hands the child the replaced stream; Node never reads the getter and the child gets fd 0, the terminal
sources: [docs/adr/terminal/0619-owner-line-discipline-makes-terminal-stdin-a-node-tty.md]
code: [packages/runtime-js/src/builtins/child_process-worker.ts, packages/runtime-js/src/builtins/stdio-fd-source.ts]
---

## Context

PR #929 review (2026-12-18). The defect is older than #929 and is on main:
`activeProcessStdio()`'s `stdin` getter reads `readable(process?.stdin)`.
fds 1/2 take the start-time sources (`PROCESS_FDS`; #929 tags them `OWN_FD`),
so they read no getter when those sources exist. #929 moved
`childTerminalOf` (which fds are the terminal) onto those sources. The
inherited stdin stream itself still comes from the getter.

Node v24.16.0 under `script -qec "node p.cjs" /dev/null`, `probes/inherit-getter/p.cjs`
(`rifty-npm-pnpm-research/terminal-tty/inherit/node-inherit-getter-spawn.txt`):

```js
for (const name of ['stdin', 'stdout', 'stderr'])
  Object.defineProperty(process, name, { configurable: true, get() { throw new Error(`guest ${name} getter`); } });
const c = require('child_process').spawn(process.execPath, ['-e', 'console.log("child", !!process.stdin.isTTY, !!process.stdout.isTTY, !!process.stderr.isTTY); process.stdin.destroy()'], { stdio: 'inherit' });
c.on('exit', (code) => require('fs').writeSync(2, `exit ${code}\n`));
```

Output: `child true true true`, then `exit 0`.

A spawn without `'inherit'` on fd 0 reads none of the throwing getters either:

- `['pipe','inherit','inherit']`, only the stdin getter replaced → `child true`, exit 0 (`node-stdin-getter-spawn.txt`);
- `['pipe','pipe','inherit']`, stdin and stdout getters replaced → `false false true 100`;
- the streams captured before the replacement, passed explicitly → `true true true 100` (`node-stdout-getter-spawn.txt`).

rifty, 2026-12-18, unit level only. A temporary vitest (not kept) ran
`installNodeProcessShim(spec)`, then the same three `defineProperty` calls,
then `resolveWorkerStdio('inherit', activeProcessStdio(), false, false)`.
It threw `Error: guest stdin getter`.

Not executed:
- the "replaced stream" outcome: `readable()` takes any object with `on`;
- a Workbench or browser user path.

Reachability from a real program (gate 2) is open.

## Question

What should rifty use as fd 0 for `'inherit'` when the guest has replaced
`process.stdin`? The capture at start (`captureProcessStdio`: `sources.stdin`)
is a raw `read`/`readSync`/`close` source: it has no `on` and no
`INHERIT_STDIN` hook. The child's input today is the parent's stdin stream
(`process-stdin-inherit.ts`). Any carrier needs that decision first.

## Next

Owner: runtime-js (child_process). Trigger: a program or package found to
redefine `process.stdin` before spawning. Alternatively, a rework of how
inherited stdin is forwarded. First step: a browser-unit row running
`p.cjs` against the live Node oracle.
