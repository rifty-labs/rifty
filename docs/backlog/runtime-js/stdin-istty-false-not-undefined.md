---
area: runtime-js
status: draft
title: Non-TTY process stdio streams report isTTY false where Node has none
created: 2026-12-18
why: Node's non-TTY stdin/stdout/stderr carry no isTTY (undefined); rifty sets own false on all three, on every host
user_story: As a CLI author checking `process.stdout.isTTY === undefined` or `'isTTY' in process.stdin`, I want Node's answer, but today rifty answers false / true
sources: [tools/node-parity-runner/cases/readline/pipe-stdin-raw-mode.case.ts, docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/process-stdin-reader.ts, packages/runtime-js/src/builtins/process-stdio-writer.ts, packages/runtime-js/src/builtins/process.ts]
---

## Context

Probe (2026-12-18, Node v24.16.0, `pnpm test:parity readline/pipe-stdin-raw-mode` with the case
printing `stdin.isTTY` unconverted, before it was committed with `!!stdin.isTTY`): Node line
`undefined false undefined undefined`, rifty `function true false undefined` (`typeof setRawMode`,
`'setRawMode' in stdin`, `isTTY`, `isRaw`; the first two since fixed). Node defines `isTTY` only on
`tty.ReadStream` (true); a pipe/file stdin has no such property. rifty's `makeStdinReader` assigns
`isTTY` (false); the stdin Duplex copies it non-enumerable; the terminal bootstrap sets it again
(`process.ts` `#applyTerminalBootstrap`). Truthiness checks and `Object.keys` agree with Node;
`=== undefined`, `'isTTY' in`, `hasOwnProperty`, `getOwnPropertyNames` and `inspect` with
`showHidden` differ (and `Object.keys` too where stdin has no handle and keeps `makeStdinReader`'s
enumerable one — not probed).

stdout/stderr (Node v24.16.0, `[s.isTTY, Object.hasOwn(s,'isTTY'), s.constructor.name]` for
stdin/stdout/stderr, stdin `</dev/null`): stdout to a pipe → `[undefined,false,ReadStream]`,
`[undefined,false,Socket]`, `[undefined,false,SyncWriteStream]`; stdout/stderr to a file → both
`SyncWriteStream`, `undefined`, not own. No non-TTY Node stdio stream has `isTTY`. rifty sets own
`false` on all three: stdin above, stdout/stderr `process-stdio-writer.ts` `applyTtyShape`
(`stream.isTTY = isTTY`). So `util-surface-completions` calling `process.stdout.isTTY = false`
Node-faithful is wrong too. 13 unit expectations encode `false` (runtime-js `src/ipc`):
`install-process-terminal-bootstrap.test.ts` ×9, `install-process-identity.test.ts` ×1,
`install-process-ipc.test.ts` ×2, `install-process-gate.test.ts` ×1. Loosened rows waiting on this
item: parity `readline/pipe-stdin-raw-mode`, no-COI `tests/no-coi/readline-stdin.spec.ts`, isolate
corpus row `readline-createinterface-process-stdin` (each `!!isTTY`), and runtime-js
`worker_threads.test.ts` (`childStdin.isTTY` expected `false`; Node's worker stdin: `undefined`); on the terminal-tty-inherit
branch, `tests/browser-unit/fixtures/tty-inherit-programs.ts` CHILD (`!!s.isTTY`, row `pipe-in
shape`). Closing tightens each to the raw value. Dedup:
`stdin-terminal-source` (terminal vs pipe provenance), `raw-stdin-deferred-items` (raw mode) —
neither covers the property's absence. Compat ⚠️: process.md «Supervised Node stdin» names it.

Console colours (PR console-auto-colour, 2026-12-21): Node's `shouldColorize` returns `isTTY` as is,
and a console writes it into a stream's `inspectOptions.colors` when that is unset. On a pipe Node's
`undefined` keeps it unset, rifty's `false` fixes it: `new Console({ stdout: process.stdout,
inspectOptions: {} })`, `c.log(1)`, then `process.env.FORCE_COLOR = '1'`, `c.log(2)` — Node colours
`2`, rifty does not.
