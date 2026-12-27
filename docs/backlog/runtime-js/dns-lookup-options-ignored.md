---
area: runtime-js
status: draft
title: dns.lookup drops its options, silently
created: 2026-12-27
why: "`{ all: true }` and `family` are dropped without a word, so a program gets another shape or another family than it asked for"
sources: [packages/runtime-js/src/builtins/null-net-stubs.ts]
code: [packages/runtime-js/src/builtins/null-net-stubs.ts]
---

## Context

`dns.lookup` and `dns.promises.lookup` read no option (`null-net-stubs.ts`, `lookupLocal`; found while
porting `util.promisify`).

- `dns.lookup('127.0.0.1', { all: true }, cb)`: Node v24.16.0 calls back
  `(null, [{ address: '127.0.0.1', family: 4 }])`, rifty `(null, '127.0.0.1', 4)`.
- A bad option (`family: 5`) is `ERR_INVALID_ARG_VALUE` in Node, accepted here.

## Challenge

challenge: 2026-12-27 — finding capture; no premise critic (README §Challenge)
