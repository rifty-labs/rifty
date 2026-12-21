---
area: terminal
status: draft
title: The colour left after console colorMode — debuglog, the fatal report, AssertionError's diff, console.clear
created: 2026-12-20
why: consoles colour as Node's (colorMode, PR console-auto-colour); three more `shouldColorize(process.stderr)` callers still print plain on a colour terminal, and `console.clear` never clears one.
user_story: As a developer running `NODE_DEBUG=x node app.js` or a failing script in the Workbench terminal, I want the debug lines, the crash report and an assert diff coloured as under Node, but today they print plain.
sources: [ADR-0624, rifty-npm-pnpm-research/sweep-2026-12-20/sweep.md, rifty-npm-pnpm-research/terminal-tty/r6-fix/colors.txt]
code: [packages/runtime-js/src/builtins/tty-colors.ts, packages/runtime-js/src/builtins/console.ts, packages/io/src/util/debuglog.ts, packages/runtime-js/src/builtins/fatal-report.ts]
---

## Context

Closed (PR `console-auto-colour`): console `colorMode` (`'auto'` per stream, `true`/`false`),
`inspectOptions` (object / per-stream Map), its throws, every printing method, the program's
global console on every host, `node -p` (parity `console/colors-*`, `console/global-redispatch`;
browser-unit `pnpm-terminal` `NODE_CONSOLE_200` is an equality). The decision is
`console.ts` `inspectOptionsFor` over `tty-colors.ts` `shouldColorize`.

Left, each a `shouldColorize(process.stderr)` caller in Node 24.16.0 that rifty prints plain:

- `util.debuglog` (`env -i FORCE_COLOR=1 NODE_DEBUG=foo`:
  `FOO \x1b[33m<pid>\x1b[39m: x 1 { a: \x1b[33m1\x1b[39m }`, `formatWithOptions({ colors })` and
  the pid through `inspect`); rifty's `io/util/debuglog.ts` formats plain;
- the uncaught-exception report: Node greys core `node:*` stack frames and colours the error's
  properties through inspect `colors`; rifty prints plain;
- `AssertionError`'s diff (`assert.deepStrictEqual({a:1},{a:2})` under `script -qc`,
  `TERM=xterm-256color`: `\x1b[32m+ actual\x1b[39m \x1b[31m- expected\x1b[39m`); rifty builds no diff
  yet (`runtime-js/assert-message-whole-value`), so its colour waits on it.

Also left: `console.clear()` writes nothing; Node writes `cursorTo(0, 0)` + `clearScreenDown` when
`_stdout.isTTY` and `TERM !== 'dumb'`.

Declared on the global console (compat process.md «Console colours»): it writes to the stream its
host gives (Workbench `node-entry-main`: `proc.stdout.write` read per line), so a program that puts
another stream in `process.stdout` after its first console line gets its next lines there; Node's
global console keeps the stream it first read. Its colours are decided by that first stream (read at
its first line, one string included; each process its own), as Node's. `node -p` of a promise
hands `log` its formatted line, not the promise (rifty reads a promise's state in a snapshot turn),
coloured by the `process.stdout` the eval started with, not the console's bound stream. `-p`'s value
goes the console's way too: after the program puts another stream in `process.stdout` past its
first line, there (Node: the first stream); a program's own `log` that defers its write to a timer
loses it (rifty's eval drain ends at the print; Node's `beforeExit` loop runs on); a `beforeExit`
listener's env change comes after the print (`runtime-js/process-before-exit-event`). A program's own
`log` that throws at the print exits 1 with the raw stack (bundle frames), not Node's `[eval]:1`
caret report and trailer. A non-Error rejection's promise line breaks over three lines
(`Promise {\n  <rejected> 5\n}`; Node one line unless the reason is a multi-line Error), as on main.

## Options or Next

Port each caller onto `shouldColorize(process.stderr)` (debuglog: `formatWithOptions` with the
decided `colors`; fatal report: inspect `colors` + Node's frame greying), parity rows on a PTY and a
pipe as `console/colors-*`. `console.clear`: on a TTY `\x1b[1;1H\x1b[0J`, parity under `tty-keys`.

## Challenge

2026-12-20 final check (fresh reviewer): 3 problems — styleText premise wrong,
`node -p` path and ignored `colorMode: true` missing, `colors` owned twice. All
three verified and fixed above.
