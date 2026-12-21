---
area: terminal
status: draft
title: Console auto-colour on a terminal TTY (console colorMode)
created: 2026-12-20
why: a terminal session now carries TERM=xterm-256color (ADR-0624), so Node colours console.log of non-strings on it; rifty's console never colours, the one visible difference left in 6 everyday sweep rows.
user_story: As a developer running `node server.js` or `npm start` in the Workbench terminal, I want `console.log(res.statusCode, body)` coloured as under Node, but today the console never colours.
sources: [ADR-0624, rifty-npm-pnpm-research/sweep-2026-12-20/sweep.md, rifty-npm-pnpm-research/terminal-tty/r6-fix/colors.txt]
code: [packages/runtime-js/src/builtins/tty-colors.ts, packages/runtime-js/src/repl/console.ts, packages/runtime-js/src/builtins/console.ts, packages/runtime-js/src/builtins/node-entry.ts, packages/runtime-js/src/builtins/util.ts, packages/io/src/repl/inspect.ts]
---

## Context

Finding. Node 24.16.0 under a PTY with `TERM=xterm-256color` prints
`console.log(200, 'hello express')` as `\x1b[33m200\x1b[39m hello express`
(sweep 2026-12-20 `raw/node/npm-b/node-server-before-reopen.json`; rows
`node server.js` ×4, `npm start`, `pnpm start`). rifty prints it plain.
Without `TERM` Node reads depth 1 and prints plain; with `CI=true
GITHUB_ACTIONS=true` depth 24, `true` yellow (`terminal-tty/r6-fix/colors.txt`).

rifty today:

- the Workbench `node` console (`repl/console.ts` `installConsole` →
  `formatArgs`) and `node:console`'s `Console` never colour (Node's
  `shouldColorize`: `FORCE_COLOR` set → depth > 2, else `isTTY` and depth > 2);
- `node -p <expr>` prints its value through `formatNodeEvalPrintValue`
  (`builtins/node-entry.ts`), not the console: Node prints it with `console.log`,
  coloured on a colour TTY;
- `new Console({ colorMode: true })` and `inspectOptions.colors` are accepted and
  ignored (`builtins/console.ts`): a silent divergence, not only a missing colour;
- three more `shouldColorize(process.stderr)` callers: `util.debuglog`
  (`env -i FORCE_COLOR=1 NODE_DEBUG=foo`: `FOO \x1b[33m<pid>\x1b[39m: x 1 { a: \x1b[33m1\x1b[39m }`,
  `formatWithOptions({ colors })` and the pid through `inspect`; rifty's `io/util/debuglog.ts`
  formats plain), the uncaught-exception report (Node greys
  core `node:*` stack frames and colours the error's properties through inspect `colors`;
  rifty prints plain) and `AssertionError`'s diff (`assert.deepStrictEqual({a:1},{a:2})` under
  `script -qc`, `TERM=xterm-256color`: `\x1b[32m+ actual\x1b[39m \x1b[31m- expected\x1b[39m`);
  rifty builds no diff yet (`runtime-js/assert-message-whole-value`), so its colour waits on it.

Pinned as a declared divergence: `tests/browser-unit/pnpm-terminal.spec.ts`
`NODE_CONSOLE_200` (Node's screen beside rifty's plain one); compat
process.md «Terminal stdin is a TTY».

Closed: `util.inspect` `colors` (`inspect.colors`, `inspect.styles`, the legacy 4th argument,
`formatWithOptions({ colors })`; parity `util/inspect-colors*`; declared — the legacy depth, own
`stylize`, options read as main — `runtime-js/inspect-colors-ceilings`). Each console above decides `colors` and hands it to inspect.
Closed (`tty-colors.ts`, parity `tty/color-depth-*`): `getColorDepth`/`hasColors`
on `tty.WriteStream.prototype`, and `util.styleText`'s rule as Node's
`shouldColorize` (FORCE_COLOR first, then a TTY with depth > 2); styleText's own gaps:
`runtime-js/style-text-node-24-gaps`. The library probes
(pnpm's yoctocolors and clipanion, vite's `debug`) read what they read under Node.

## Options or Next

One mechanism left, a parity-backed port of Node: console `colorMode`
(`'auto'`, `true`) in every console a terminal program writes through, `node -p`
included, deciding through `tty-colors.ts` `shouldColorize` (the one env → depth
owner), then the other `shouldColorize(process.stderr)` callers (debuglog, fatal report).

## Challenge

2026-12-20 final check (fresh reviewer): 3 problems — styleText premise wrong,
`node -p` path and ignored `colorMode: true` missing, `colors` owned twice. All
three verified and fixed above.
