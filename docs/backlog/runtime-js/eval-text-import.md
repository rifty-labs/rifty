---
area: runtime-js
status: draft
title: "`import()` in text an indirect `eval` compiles loads the module Node loads"
created: 2026-12-23
why: "rifty rewrites the text of a direct `eval` a module calls, literal or built at run time; the text of `(0, eval)(…)`, `eval?.(…)`, `globalThis.eval(…)`, an aliased or a locally bound `eval`, an `eval` inside another's text, and the SDK's `runtime.eval` code, compiles as written, so its `import()` is the engine's and fails with the engine's error where Node loads the module"
sources: [ADR-0641, docs/public/compat/modules.md, tools/node-parity-runner/cases/modules/runtime-built-import-scopes.case.ts]
code: [packages/runtime-js/src/module-loader/direct-eval-import.ts, packages/runtime-js/src/module-loader/function-construct-sites.ts]
---

## Context

`(0, eval)("import('./x.mjs')")` in `/w/m.cjs`: Node v24.16.0 loads `/w/x.mjs` (base = the calling
module). In a rifty Worker the engine resolves the text itself: a relative specifier fails with
Chromium's `Failed to fetch dynamically imported module` / `Failed to resolve module specifier`.
Also a local binding named `eval` that holds the real one (`function (eval) { eval("import(…)") }`).

Same for the code of the SDK's `runtime.eval` (`repl/eval.ts` compiles it with the host's
`Function`): `import('node:fs')` rejects with `Failed to fetch dynamically imported module: node:fs`
(Chromium 2026-12-31). A program that waits on nothing but such an `import()` may end with code 0
before the rejection: the engine's request holds no process.

Until ADR-0641 a module whose literal text showed such a call was refused at load; composed text
never was. A direct `eval`'s text, composed too, goes through the loader since 2026-12-31 (F18); a
replaced `eval` gets the text as written. Left out: `eval(...a)`, `\u0065val(t)` in a module without
another `eval`, a composed text of a CommonJS `node -e` program, anything inside a `with` (its object
names there), and a text acorn does not read (`new.target`, `super()`, `f()++`, `import <!-- …`).

An `eval` inside another's text: routing it means rewriting every text that says `eval`, `import()` or
not. Tried in #2260 and taken out: 2.9 µs a call, error columns, `with (proxy)`, `RegExp.$1`.

Quadratic pre-check (`mayCall`, `source-trivia.ts`) on a contrived composed text: n × `import/*` in one
comment, then another comment or a run of spaces. Each `import` re-reads the rest of that comment when a
second comment after it evicts the cached end, or the run of spaces after it (spaces are never cached), so
the "read once" of `End`'s doc comment does not hold there. 2027-01-01, main `c0e637055e`, parity runner (Node
host), a module's `eval(t)`, value as Node's:
`'/* ' + 'import/*'.repeat(20000) + '*/ /*b*/ 1'` (156 KB) 0.8 s, Node 0 ms; with `' '.repeat(160000)` in place of
`/*b*/` (313 KB) 4 s; n = 10 000 (spaces n × 8) a quarter of that (`mayCall` alone); the comment alone 1 ms.

## A function's text run by an indirect `eval` or `vm` ends the program silently

Since 2027-01-01 (F18) `toString()` of a module function, and of one a direct `eval`'s text makes, holds `import(…)`
as the source has it (parity `modules/function-source-text`, `modules/eval-text-function-source`). Before, it held
rifty's name for `import`, and code built from it threw `ReferenceError: __import is not defined` at once.

`const f = () => import('./dep.mjs')` in `/w/m.cjs`, Chromium 2027-01-01 (browser spec `function-text-elsewhere`):

| program | Node | rifty |
|---|---|---|
| `(0, eval)('(' + f + ')')().then(print)` | prints `dep` | exit 0, no output |
| `vm.runInThisContext('(' + f + ')')().then(print, printCode)` | `ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING` | exit 0, no output |

The engine's own `import()` (above): the browser's request holds no process. A `data:` URL loads, in `vm` too (Node
rejects it there). `vm`'s context scripts and `vm.compileFunction` answer as Node already (`vm/import-callback.ts`);
`runInThisContext` compiles its text as a global script, where the text's `import()` would need a helper that
outlives the script (a global binding of rifty's, a word for the `toString` mask): not done.

## Next

Owner runtime-js (module-loader). Trigger: a real program that builds an `import()` an indirect `eval` compiles.
