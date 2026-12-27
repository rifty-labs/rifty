---
area: runtime-js
status: draft
title: CJS→ESM namespace reflection
created: 2026-07-12
why: the namespace of a CommonJS module is an ordinary object to reflection, not Node's module namespace
user_story: As a package author reflecting on a CommonJS namespace, I want it to match Node 24.
sources: [ADR-0004, ADR-0348, ADR-0687, Node-v24.16.0-probe]
code: [packages/runtime-js/src/module-loader/loader.ts, packages/runtime-js/src/module-loader/interop.ts]
---

## Context

ADR-0348 pins CJS names/re-exports to static analysis, excludes computed runtime
keys, snapshots values, and validates ordinary CJS/builtin named edges before
evaluation; names and re-exports are Node's (ADR-0687). One residual remains:

- the stable null-prototype namespace still has ordinary-object descriptors and
  mutation/reflection behavior, not Node's Module Namespace exotic semantics;
  notably `Object.keys(namespace)` does not read a TDZ binding through exotic
  `[[GetOwnProperty]]` and therefore misses Node's `ReferenceError`.

The completion contract needs Node v24.16.0 differential cases for
descriptors, `Object.isExtensible`, writes/deletes,
`defineProperty`, `Symbol.toStringTag`, and cross-realm reflection. Ordinary
CJS re-export traversal, name discovery, value snapshots, and identity are
already delivered and outside this draft.
