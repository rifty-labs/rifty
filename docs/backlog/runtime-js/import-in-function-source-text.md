---
area: runtime-js
status: draft
title: "`fn.toString()` shows `import_meta` for `import.meta`, so code built from that text throws"
created: 2026-12-27
why: "the loader renames `import.meta` in a module's source; `toString()` of a function that reads it shows the name, and code built from that text refers to a name that exists only in that module"
user_story: As a developer whose tool compiles a module function's text elsewhere (make-synchronous, Vite's workers), I want `import.meta` in it to read as in Node
sources: [docs/public/compat/modules.md, ADR-0636, "tools/node-parity-runner/cases/modules/function-source-text.case.ts"]
code: [packages/runtime-js/src/module-loader/esm-ast.ts, packages/runtime-js/src/module-loader/esm-job-preparation.ts, packages/runtime-js/src/internal/async-context-text.ts]
---

## Context

Parity runner, Node v24.16.0, 2027-01-01, an ES module:

| code | Node | rifty |
|---|---|---|
| `String(() => import.meta.url)` | `() => import.meta.url` | `() => import_meta.url` |
| `new Function('return ' + (() => import.meta.url))()()` | `SyntaxError: Cannot use 'import.meta' outside a module` | `ReferenceError: import_meta is not defined` |
| `Object.getPrototypeOf(import.meta)` | `null` | `Object.prototype` |

`import(…)` and `Function` in such a text read as the source's since 2027-01-01 (F18): the loader's names
for them are as long as the words and `Function.prototype.toString` gives the words back
(`internal/async-context-text.ts`). `import.meta` can take the same road: `ªmport.meta`, the object a property
of the `import()` helper (tried in #1915, commit 701ffaa4d6).

## Next

Owner runtime-js (module-loader). Next step of F18.
