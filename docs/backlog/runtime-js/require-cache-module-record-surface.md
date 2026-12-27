---
area: runtime-js
status: draft
title: `require.cache` must expose and control CJS module records
created: 2026-07-12
why: loader-created require functions expose a detached empty object and CJS-local require has no cache property
user_story: As a Node program that inspects or deletes `require.cache[require.resolve(id)]`, I want the operation to observe and reload the same CJS records as Node, but today it is disconnected from rifty's ModuleRegistry.
sources: [ADR-0004, Node-v24.16.0-probe]
code: [packages/runtime-js/src/module-loader/cjs.ts, packages/runtime-js/src/module-loader/loader.ts, packages/runtime-js/src/module-loader/registry.ts]
---

## Context

`createRequire()` currently assigns a fresh empty object to `req.cache`; the
per-module CJS `require` function does not expose `.cache`. Neither view owns or
mutates `ModuleRegistry`. ADR-0325 puts record creation, fields,
parent/children lifecycle, loaded transitions, and failed-load unlink on that
registry. This item owns only one public cache view plus Node-compatible
delete/reload behavior. An already cached ESM namespace for the same URL
remains cached. Rifty's explicit
`loader.invalidate(id)` is a separate, intentionally stronger HMR operation
that coherently drops the execution record and derived namespace. Do not claim
that operation as `require.cache` parity.

Node v24.16.0's file translator itself raises `ERR_INTERNAL_ASSERTION` when a
failed `require()` has scheduled a self-import. Rifty's directed
`NotImplementedError('module-loader.cjs-import-job-failed-require')` remains a
separate loader ceiling; this cache facade cannot relabel or silently bypass it.

## Landed — 2026-11-22

ADR-0571: `require.cache` is the loader's CJS record
object (delete reloads, an assigned entry is returned). Since ADR-0686 it holds ES modules
`require` loaded too (parity `modules/require-esm-cache`). Remaining: the failed-require
self-import ceiling above.

A module that deletes itself from `require.cache` while loading and then `import()`s its own file
(Node v24.16.0): `delete require.cache[__filename]; exports.p = import('./self.cjs')` — Node runs the
file again and gives the second run's exports; rifty the first run's. `require` in the same place runs
it again.
A static import on the way (`p.cjs` deletes itself, `require('./p.mjs')`, which imports `p.cjs`): Node
runs the file again; rifty throws `Cannot require() ES Module … in a cycle`.

Edits of `require.cache` around an ES import of the same file: `cjs-import-evaluation-state`.
