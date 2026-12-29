---
area: runtime-js
status: draft
title: "A main's own error in the turn and the hands Node tells it in"
created: 2026-12-29
why: "an `exit()` queued before the throw, or a replaced `Module._load` that catches it, ends the program otherwise than in Node"
sources: [tools/node-parity-runner/cases/process/main-error-turn.case.ts, docs/public/compat/process.md]
code: [packages/runtime-js/src/module-loader/loader.ts, packages/runtime-js/src/module-loader/main-routing.ts, packages/runtime-js/src/builtins/node-entry.ts]
---

## Context

Node v24.16.0 against rifty, the promise jobs a main had queued that ran before its error was told (2026-12-29):

| Main | Node | rifty |
|---|---|---|
| ES module that awaited nothing itself, wherever in the graph it throws, after `--import` or not | 4 | 4 (parity `process/main-error-turn`) |
| CommonJS after `--import` | 3 | 3 (the same) |
| ES module that throws behind its own `await 0` | 5 | 7 |
| `--input-type=module -e` that throws at once | 4 | 5 |

A CommonJS main under `-r ./pre.cjs`, which wraps `Module._load` in `try`/`catch`: Node's wrapper catches the main's
throw (`caught oops`, status 0; an error it throws instead is the one told). rifty tells the error as the file throws,
before the wrapper: `Error: oops`, status 1. `main` has it too (review of the `node:test` PR).

Also other than Node, `main` too (the same review): a `process.nextTick` queued before an ES module's throw runs
before the error is told (Node: after); under `--import`, a `Module.runMain` replaced by `-r` is called behind the
`--import` modules (Node: ahead of them). Two `run({ isolation: 'none' })` started together: the second's file is its
own main (Node: the first's is, for both). `node --import ./x.mjs --test --test-isolation=none a.cjs`, where `x.mjs`
imported `a.cjs`: it is the main here, in Node there is none. A `resolve` hook
that itself starts a main ends the runner's first file being one (review of PR #1999).

## Next

The wrapper: `onThrow` where `Module._load` returns to its caller, not in the claim of the file.
