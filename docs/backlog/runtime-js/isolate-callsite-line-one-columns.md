---
area: runtime-js
status: draft
title: Isolate host — a stack hook's CallSites give Node's column on a CommonJS module's first line
created: 2026-12-24
why: "`getColumnNumber()` and `toString()` in an `Error.prepareStackTrace` hook are ~105 to the right on line 1 (the wrapper's length), so a program that prints or compares them there differs from Node; the browser hosts are right (ADR-0638)."
sources: [docs/adr/runtime-js/0638-a-guest-stack-hook-gets-module-callsites-with-their-file-name.md, docs/public/compat/modules.md]
code: [packages/runtime-js/src/internal/error-stack-hook.ts, packages/runtime-js/src/builtins/fatal-report.ts]
---

## Context

The isolate's fatal report moves the line-1 columns of every frame line back by the wrapper's length.
It gets a finished text and cannot tell who wrote each frame: V8 (raw columns) or a guest's hook. So
hooks read raw columns there (`leaveColumnsToReport`) and the report is right for both. Pins:
`node-file-pins.json`, isolate, `throw-line-one-callsites` and `stack-callsite-text`.

Tried in PR #1078 and dropped, all with source columns in the hook and a report that knows the hook's text:

- by the error (a `WeakMap`): isolated-vm hands the report a copy of a rejection's error;
- by the whole text (the last 64): `emit('error')`, `assert.ifError`, axios and nested-error-stacks add
  lines to `err.stack`, and V8's and a hook's frames meet in one text;
- `compileScript({ columnOffset })`: ADR-0638 §Alternatives.

Not tried in the tree: by the frame line (a line is a hook's if one of the last texts holds it). A round 5
reviewer had it right on a patched guest for about 100 programs; a raw line equal to a hook's is its open case.

## Next

Owner runtime-js. Trigger: a program on the isolate host that needs a first-line column from a CallSite
(a one-line bundle with its own source-map consumer that does not throw).

Dedup: `cjs-wrapper-stack-positions` owns `err.stack` text on all hosts; this one the isolate's CallSites.

## Challenge

challenge: 2026-12-24 — finding capture; no premise critic (README §Challenge)
