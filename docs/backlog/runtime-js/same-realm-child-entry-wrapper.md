---
area: runtime-js
status: draft
title: "A same-realm `node` child's file runs as a function body: stack 4 lines down, no report head, no module scope"
created: 2027-01-01
why: a program a same-realm child runs reads other positions, frames and `module`/`__filename` than in Node
sources: [tools/node-parity-runner/cases/child_process/same-realm-shebang-declared.case.ts, PR-2276]
code: [packages/runtime-js/src/builtins/child_process-exec.ts]
---

## Context

`execScript` compiles the entry with `new HostFunction(14 params, body)` (V8: `(function anonymous(…\n) {\n`, +2
lines), then re-wraps its `toString()` in `new HostFunction('console', {…}, 'return (…)')` (+2). It is not the
loader's CommonJS record: no `module`, `exports`, `__filename`, `__dirname`, `require.main`.

Measured 2027-01-01, Node 24.16.0 vs the in-process parity runner (`patchesSharedRealm`), `execFile('node', [f])`,
line 1 a `#!` or `//` comment (same on both):

| program | Node | rifty |
|---|---|---|
| `new Error().stack` frame at line 3 col 13 | `Object.<anonymous> (f.js:3:13)` | `anonymous (f.js:7:13)` |
| uncaught `null.f` at 5:8 | head `f.js:5` / source / caret, frame `f.js:5:8` | no head, frame `f.js:9:8` |
| `let b = ;` at line 3 | head `f.js:3` / source / caret, `SyntaxError: Unexpected token ';'` | the message only, frame `new Function (<anonymous>)` |
| `typeof module, exports, __filename, __dirname, require.main` | `object object string string object` | `undefined` ×5 |

Declared rows: `nodeDeclared` of the case above (reds when a difference goes). Reach: SDK `createSandbox()` without
`toolchain`, any program a child runs there; Workbench and toolchain children go to a Worker (not this path).
Columns are kept. Dedup: `same-realm-child-process-object-shape` (`process`), `same-realm-child-dynamic-import`
(`import()`); none names the wrapper. Changing it changes every same-realm child's stack (B09 chose not to).
