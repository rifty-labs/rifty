---
area: runtime-js
status: draft
title: rifty's Console table, count/time, trace, groupIndentation and require('node:console') identity differ from Node's
created: 2026-12-21
why: since PR console-auto-colour the program's global console on every host is rifty's `Console` (table, count, time, trace reach the Workbench terminal), so the class's old gaps now print or throw where Node prints otherwise.
user_story: As a developer running a script that calls `console.table(map)` or `console.count(i)` in the Workbench terminal, I want Node's lines, but today rifty prints an empty table or separate counters.
sources: ["PR #995 review 2026-12-21 (Codex, Claude, Antigravity reviewers), probes `node -e` v24.16.0 below"]
code: [packages/runtime-js/src/builtins/console.ts]
---

## Context

Probe 2026-12-21, Node v24.16.0 `node -e` on a pipe vs rifty at PR #995 (`console.ts`); all in
the `Console` class before that PR, reached by Workbench programs since (on main their global
`table`/`count`/`time` went to the worker's devtools). `table` of an object or array is Node's
since (parity `console/table-object-rows`); left below.

- `console.table(new Map([['x', 2]]))`: Node `(iteration index) │ Key │ Values` with `0 │ 'x' │ 2`
  (`Set`: `(iteration index) │ Values`); rifty an empty `(index)` table.
- `console.table([{ n: [1, 2, 3, 4], o: { a: { b: { c: 1 } } } }])`: Node cells
  `[ 1, 2, 3, ... 1 more item ]`, `{ a: [Object] }` (`_inspect`: depth 0, or -1 past 2 keys,
  `maxArrayLength: 3`, `breakLength: Infinity`); rifty `[ 1, 2, 3, 4 ]`, `{ a: { b: { c: 1 } } }`.
- `console.count(1); console.count('1')`: Node `1: 1`, `1: 2` (label `${label}`); rifty `1: 1`,
  `1: 1`. `time(1); timeEnd('1')`: Node `1: <n>ms`; rifty warns no such label.
- `timeEnd('x')` / `timeLog('x')` without `time`, `time('a')` twice, `countReset('nope')`: Node
  `process.emitWarning` (`(node:PID) Warning: No such label 'x' for console.timeEnd()` + the
  `--trace-warnings` hint, after the current line, `NODE_NO_WARNINGS` quiets it); rifty writes
  `Warning: …` at once to the console's stderr inside the group indent; `countReset` silent.
- `timeEnd` / `timeLog` duration: Node `formatTime` (`internal/util/debuglog`, via
  `--expose-internals`) `1.5ms`, `0.1ms`, `12.3ms`, `1:05.123 (m:ss.mmm)` for 1.5 / 0.1 / 12.3 /
  65123 ms; rifty `1.500ms`, `0.100ms`, `12.300ms`, `65.123s` (`toFixed(3)`, seconds past 1000).
- `console.table([{ name: '日本', e: '😀' }])`: Node sizes cells by `getStringWidth` (`name`
  column 8 wide, `'日本'` taking 6); rifty by `.length` past escapes, so the borders slip.
- `new Console({ stdout, groupIndentation: 1001 })` (`1.5`, `-1`): Node `ERR_OUT_OF_RANGE`
  (`'2'`: `ERR_INVALID_ARG_TYPE`); rifty accepts (`-1` throws in `group()`).
- `console.trace('t')`: rifty's first frame is its own `console.trace` (`console.ts`); Node hides it
  (`ErrorCaptureStackTrace(err, trace)`). `Error.stackTraceLimit = 0`: Node `Trace: t`; rifty adds
  `Error: Trace`.
- `require('node:console') === console`: Node `true`; rifty `false` where the host installs the
  global console (`installConsole`: Workbench `node-entry-main`, no-COI commands and children), a
  separate instance (its own counters, timers, group indent; a program's replaced `console.log`
  gets none of its `count` lines). Same-realm children and the isolate guest: `true`.
  That module console keeps its streams per process object (`console.ts` `defaultStreams`): in a
  reused no-COI realm (one `riftyProcess`, `openCommandStdio` per command) a later command's
  `require('node:console').log` writes to, and colours by, the first command's `process.stdout`
  (PR #995 review; the write target predates it). Node: each process its own.
- No-COI owner realm: its global console comes with its program (`createRuntimeProgram`, out of
  the start set, ADR-0620). An install after the program failed to load (long ops start "once it
  is installed or failed") has none: npm-client's `console.warn` lines go to the Worker's own
  console, not the toolchain's stderr, as the boot-installed console sent them before PR #995.

## Question

Port `lib/internal/console/constructor.js` + `cli_table.js` for these (table's Map/Set/iterator
rows, `_inspect` and `getStringWidth`, label coercion, `emitWarning`, `formatTime`, `validateInteger` on `groupIndentation`,
trace's frame), and whether `require('node:console')` can be the global console object on every
host (the Workbench global console writes through its host's sink).
