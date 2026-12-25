---
area: runtime-js
status: draft
title: require('node:console') is not the global console; console.table of an iterator is empty
created: 2026-12-21
why: a program that replaces `console.log` or counts through `require('node:console')` meets a second console; `console.table(map.entries())` prints an empty table.
user_story: As a developer whose program logs through `require('node:console')`, I want the console I replaced or indented, but today rifty gives a separate instance on the Workbench and no-COI hosts.
sources: ["PR #995 review 2026-12-21 (Codex, Claude, Antigravity reviewers), probes `node -e` v24.16.0 below"]
code: [packages/runtime-js/src/builtins/console.ts]
---

## Context

`table`, `count`, `time`, `trace` and `groupIndentation` are Node's since ADR-0663 (parity `console/*`). Left,
Node v24.16.0 vs rifty:

- `console.table(new Map([['x', 2]]).entries())`: Node reads the entries through V8's `previewEntries`; JS cannot
  without using the iterator up, so rifty prints an empty table.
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

Can `require('node:console')` be the global console object on every host (the Workbench global console
writes through its host's sink)?
