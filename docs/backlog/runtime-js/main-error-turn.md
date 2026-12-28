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
| ES module that throws at once, after `--import` or not | 4 | 4 (parity `process/main-error-turn`) |
| CommonJS after `--import` | 3 | 3 (the same) |
| ES module that throws behind `await 0` | 6 | 8 |

A CommonJS main under `-r ./pre.cjs`, which wraps `Module._load` in `try`/`catch`: Node's wrapper catches the main's
throw (`caught oops`, status 0; an error it throws instead is the one told). rifty tells the error as the file throws,
before the wrapper: `Error: oops`, status 1. `main` has it too (review of the `node:test` PR).

## Next

The wrapper: `onThrow` where `Module._load` returns to its caller, not in the claim of the file.
