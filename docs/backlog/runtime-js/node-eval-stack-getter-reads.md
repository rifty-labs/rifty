---
area: runtime-js
status: draft
title: "The fatal report reads a thrown value's `stack` as many times as Node"
created: 2026-11-22
why: "a `stack` getter with effects runs one time more or less than in Node before the report of `node -e`"
sources: [PR-421-external-review-round-1, docs/public/compat/process.md]
code: [packages/runtime-js/src/module-loader/node-eval-error.ts, packages/runtime-js/src/builtins/fatal-report.ts]
---

## Context

Isolate, Node v24.16.0, 2026-12-26 (status and text are Node's in all but the last row):

| program | Node reads | rifty |
|---|---|---|
| `-e`, an Error thrown in a timer or a tick | 3 | 4 |
| `-e` or a required file, `throw { get stack() {…} }` at the top level | 3 | 2 |
| `-e`, a timer; the getter throws on its second read | prints the first read's text | `Error: original` and the hint |

Cause: `projectNodeEvalError` reads `stack` ahead of the report, to name `eval`'s frame as Node does. Trigger: a
program whose getter counts, or the next change to the projection.

The moment too: for an error thrown at the top level of `-e`, Node reads `stack` before `uncaughtException`
listeners (its `[eval]` decoration), rifty after. Isolate `runCode`, Node v24.16.0, `main` `45f45b5e25`,
2027-01-01 (`reference/isolate-error-stack-read-before-listeners/probe-output.txt`, rows `*.e`):

| program | Node | rifty |
|---|---|---|
| an `'exit'` listener sets `e.message = 'updated'`, then `throw e` | `Error: initial` | `Error: updated`; no header (`isolate-fatal-report-header`) |
| own `stack` getter setting `exitCode = 42`; an `uncaughtException` listener handles | getter runs, 42 | getter does not run, 0 |
| a listener prefixes `message`, prints `err.stack`'s first line, `exit(3)`; top-level or in-function throw | `[eval]:2` | `Error: my-cli failed: initial` |

## Challenge

challenge: 2026-11-22 — finding capture; no premise critic (README §Challenge)
