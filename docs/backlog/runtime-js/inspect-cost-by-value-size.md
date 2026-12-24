---
area: runtime-js
status: draft
title: "util.inspect ends an isolate run by memory or time on a holed 8 Mi array and on a long Buffer that holds itself"
created: 2026-12-01
why: printing a holed 8 Mi array, or a 64 KiB Buffer that is its own property, ends an isolate run; Node prints each
sources: ["PR #515 review round 1", docs/backlog/runtime-js/inspect-long-typed-array-extra-keys.md]
code: [packages/io/src/internals/inspect-bindings.ts]
---

## Context

Node's own inspect since ADR-0663. Isolate `runCode` (256 MiB, 8 s) and `node -e` (v24.16.0), 2026-12-24:

| program (`console.log(require('util').inspect(v).length)`) | rifty | Node |
|---|---|---|
| `v = Array.from({ length: 8 << 20 }, () => 1); delete v[0]` | `termination: memory` (`Object.keys` of a holed array) | 628 |
| `v = Buffer.alloc(65536); v.self = v` | `termination: timeout` | 111888 |

The second recurses until the stack ends in both; the isolate's stack is deeper (`Buffer.alloc(3)`: 130437
characters, Node 15012). Equal since ADR-0663: a holed 4 Mi array, a Proxy of a 16 MiB typed array.

## Question

Does a program meet either?

## Challenge

challenge: 2026-12-01 — finding capture; no premise critic (README §Challenge)
