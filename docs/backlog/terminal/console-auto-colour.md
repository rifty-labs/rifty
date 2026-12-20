---
area: terminal
status: draft
title: Console auto-colour on a terminal TTY (getColorDepth, hasColors, inspect colors)
created: 2026-12-20
why: a terminal session now carries TERM=xterm-256color (ADR-0624), so Node colours console.log of non-strings on it; rifty's console never colours, the one visible difference left in 6 everyday sweep rows.
user_story: As a developer running `node server.js` or `npm start` in the Workbench terminal, I want `console.log(res.statusCode, body)` coloured as under Node, but today the TTY streams lack getColorDepth/hasColors and the console never colours.
sources: [ADR-0624, rifty-npm-pnpm-research/sweep-2026-12-20/sweep.md, rifty-npm-pnpm-research/terminal-tty/r6-fix/colors.txt]
code: [packages/runtime-js/src/builtins/tty-classes.ts, packages/runtime-js/src/repl/console.ts, packages/runtime-js/src/builtins/console.ts, packages/runtime-js/src/builtins/node-entry.ts, packages/runtime-js/src/builtins/util.ts, packages/io/src/repl/inspect.ts]
---

## Context

Finding. Node 24.16.0 under a PTY with `TERM=xterm-256color` prints
`console.log(200, 'hello express')` as `\x1b[33m200\x1b[39m hello express`
(sweep 2026-12-20 `raw/node/npm-b/node-server-before-reopen.json`; rows
`node server.js` ×4, `npm start`, `pnpm start`). rifty prints it plain.
Without `TERM` Node reads depth 1 and prints plain; with `CI=true
GITHUB_ACTIONS=true` depth 24, `true` yellow (`terminal-tty/r6-fix/colors.txt`).

rifty today:

- a TTY `process.stdout`/`stderr` has no `getColorDepth`/`hasColors`
  (`undefined`; Node: functions reading `FORCE_COLOR`, `NO_COLOR`,
  `NODE_DISABLE_COLORS`, `TERM`, `COLORTERM`, `CI`, `TMUX`…);
- the Workbench `node` console (`repl/console.ts` `installConsole` →
  `formatArgs`) and `node:console`'s `Console` never colour (Node's
  `shouldColorize`: `FORCE_COLOR` set → depth > 2, else `isTTY` and depth > 2);
- `node -p <expr>` prints its value through `formatNodeEvalPrintValue`
  (`builtins/node-entry.ts`), not the console: Node prints it with `console.log`,
  coloured on a colour TTY;
- `new Console({ colorMode: true })` and `inspectOptions.colors` are accepted and
  ignored (`builtins/console.ts`): a silent divergence, not only a missing colour;
- `inspect` has no `colors` option (this item owns it;
  `runtime-js/util-surface-completions` points here).

Pinned as a declared divergence: `tests/browser-unit/pnpm-terminal.spec.ts`
`NODE_CONSOLE_200` (Node's screen beside rifty's plain one); compat
process.md «Terminal stdin is a TTY».

Libraries that probe the methods take their fallbacks today, independent of
`TERM` (pnpm's yoctocolors `hasColors?.() ?? false`, clipanion's
`'getColorDepth' in`, vite's `debug`); adding the methods changes their output
too: each such reading belongs in this item's parity.

## Options or Next

Three mechanisms, each a parity-backed port of Node: `getColorDepth`/`hasColors`
on `tty.WriteStream`; console `colorMode` (`'auto'`, `true`) in every console a
terminal program writes through, `node -p` included; `inspect` `colors` (stylize
per type, Node's `inspect.styles`). `util.styleText` already asks `hasColors`
then `getColorDepth() > 1` then `isTTY` (`builtins/util.ts` `shouldApplyStyle`):
it changes with the methods; Node's `shouldColorize` takes `FORCE_COLOR` first and
depth > 2 — in this item's parity.

## Challenge

2026-12-20 final check (fresh reviewer): 3 problems — styleText premise wrong,
`node -p` path and ignored `colorMode: true` missing, `colors` owned twice. All
three verified and fixed above.
