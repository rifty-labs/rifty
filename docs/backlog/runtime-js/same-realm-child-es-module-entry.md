---
area: runtime-js
status: draft
title: "A same-realm `node` child runs an ES module entry as a CommonJS-like function body"
created: 2027-01-01
why: an `.mjs` or `"type":"module"` entry sees `require` and a non-undefined `this`, and module syntax is a SyntaxError where Node runs it
sources: [tools/node-parity-runner/cases/child_process/same-realm-shebang-declared.case.ts, PR-2276]
code: [packages/runtime-js/src/builtins/child_process-exec.ts]
---

## Context

`execScript` compiles any entry as the body of a sloppy function (`same-realm-child-entry-wrapper`), whatever its
format. Measured 2027-01-01, Node 24.16.0 vs the in-process parity runner (`patchesSharedRealm`),
`execFile('node', [f])`, with and without a `#!` line (same on both, but for the BOM row):

| entry | Node | rifty |
|---|---|---|
| `.mjs` / `"type":"module"` `.js`: `typeof require, typeof module, this === undefined` | `undefined undefined true` | `function undefined false` |
| `import { sep } from 'node:path'` | runs | `SyntaxError: Cannot use import statement outside a module`, exit 1 |
| `export const a = 1` | runs | `SyntaxError: Unexpected token 'export'`, exit 1 |
| `import.meta.url` | runs | `SyntaxError: Cannot use 'import.meta' outside a module`, exit 1 |
| top-level `await null` | runs | `SyntaxError: await is only valid in async functions and the top level bodies of modules`, exit 1 |
| `.json` of a `#!` or `//` line, then `[1]` | `SyntaxError: … is not valid JSON`, exit 1 | nothing, exit 0 (on main the `#!` file: `SyntaxError`, exit 1) |
| `.wasm` or `.node` of such a line, then `console.log('ran')` (a probe, no row) | `CompileError`; `Error: … file too short`; exit 1 | `ran`, exit 0 (on main the `#!` file: as above) |
| `\uFEFF#!/usr/bin/env node`, then `console.log('ran')`, `.mjs` (a probe, no row) | `ran` | `SyntaxError: Invalid or unexpected token`, exit 1, on main too; with `//` for `#!` it runs |

The first row and the `.json`, `.wasm`, `.node` ones are quiet: a program that branches on `typeof require` takes the CommonJS branch, and a
file that is no JavaScript is run as such. Declared rows:
`nodeDeclared` of the case above. Reach: SDK `createSandbox()` without `toolchain`; Worker routes load through the
loader (not measured here). Dedup: `same-realm-child-dynamic-import`, `esm-loader-node-divergences` (loader ESM,
not the child entry).
