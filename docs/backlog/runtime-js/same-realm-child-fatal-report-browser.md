---
area: runtime-js
status: draft
title: "In Chromium a same-realm `node` child that dies of an error leaves its parent nothing on stderr"
created: 2027-01-01
why: the program ends with status 1 and no message, where Node prints the error report; the parity runner's Node host prints it
sources: [tests/browser-unit/same-realm-shebang.spec.ts, PR-2276]
code: [packages/runtime-js/src/builtins/child_process-exec.ts]
---

## Context

Found by B09 (2027-01-01) in Chromium (Playwright 1.60.0 headless shell), `spawnRuntime` with
`packages/runtime-js/src/worker-entry.ts` (the SDK's `createSandbox()` without `toolchain`), parent
`cp.execFile('node', [f], (e, out, err) => …)`:

| `f` | Node 24.16.0 `e.code`, first 5 lines of `err` | rifty `e.code`, `err` |
|---|---|---|
| `null.f;` | 1, `f:1` / `null.f;` / caret / empty / `TypeError: Cannot read properties of null (reading 'f')` | 1, `""` |
| `let b = ;` | 1, `f:1` / `let b = ;` / caret / empty / `SyntaxError: Unexpected token ';'` | 1, `""` |
| `\uFEFF#!…`; a line before `#!` | 1, `f:1` (`f:2`) / the line / caret / empty / `SyntaxError: Invalid or unexpected token` | 1, `""` |
| `console.error('to stderr'); process.exitCode = 3` | 3, `to stderr\n` | 3, `to stderr\n` |

Probe: the spec's fixture with those three files added, printing the whole `err` of a non-0 child (PR 2276's
work, not kept in the repo); the spec keeps the `#!` rows.

The in-process parity runner (Node host, same `execScript`) gives the message line
(`parity child_process/same-realm-shebang`, rows `bom-sb.js`, `line2-sb.js`). Where the text goes in Chromium
(the Worker's console, nowhere): not measured. Declared row: `tests/browser-unit/same-realm-shebang.spec.ts`
(`declared`, the two `SyntaxError` rows). Dedup: `same-realm-child-entry-wrapper` (report head and positions on
every host), `same-realm-child-async-throw-ownership` (which listener hears a callback's throw).
