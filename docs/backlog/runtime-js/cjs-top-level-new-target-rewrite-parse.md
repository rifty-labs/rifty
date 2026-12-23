---
area: runtime-js
status: draft
title: "A CommonJS file using top-level `new.target` loads as in Node whatever words it contains"
created: 2026-11-23
why: Node compiles CJS as a function body, where `new.target` is valid; rifty's rewrite pass parses it as a Script and throws ModuleLoadError once the text contains `import`, `eval` or `Function`
sources: [PR-421-external-review-round-3]
code: [packages/runtime-js/src/module-loader/cjs.ts]
---

## Context

Found by the PR #421 external review (round 3), not in the corpus of
ADR-0571. Reproduced by this capture (2026-11-23).

| `x.cjs` body | Node v24.16.0 (`node x.cjs` and `require('./x.cjs')`) | rifty isolate `require('./x.cjs')` |
|---|---|---|
| `console.log(new.target);` | `undefined`, exit 0 | `undefined` |
| `console.log(new.target); // import` | `undefined`, exit 0 | `ModuleLoadError` `SYNTAX_ERROR` `Failed to parse CJS source for /workspace/x.cjs: 'new.target' can only be used in functions and class static block (1:12)` |
| `console.log(new.target); import('fs').then(m=>console.log(typeof m.readFileSync));` | `undefined`, `function` | same ModuleLoadError |
| `console.log(new.target, typeof Object);` | `undefined function` | same ModuleLoadError |

rifty: `runCode` from `packages/isolate-host/dist` (built 2026-11-23 00:26,
after HEAD eccbe3a9d). A `.mjs` with top-level `new.target` is a SyntaxError
in Node (`new.target expression is not allowed here`): ESM is not affected.

Cause (read): the acorn pass over the CJS source, `sourceType: 'script'` at
top level — `rewriteCjsSource`, gated by `routingToken` (`Function`, `import`,
`eval`); acorn raises on `new.target` outside a function, Node's
`compileFunction` body accepts it. The gate makes the load depend on a word
in a comment. Whatever the parse catch consults first (at eccbe3a9d
`cjsSyntaxError`, a V8 function-body compile that accepts `new.target`), the
ModuleLoadError wrapper is what reaches the guest.
Row 4 loads since 2026-12-23 (ADR-0641: `Object` no longer starts the pass).
Same parse, same refusal: `await` read as a top-level name (`var await = 1; f(await)`), and an
assignment to a call (`f()++`), which V8 accepts and acorn does not; the second also in a
`new Function` body that holds `eval` or `import`.
Dedup: no backlog/traps/ADR-declined match for `new.target`; neighbours, not
duplicates: `module-compile-error-node-syntax-error` (owns the
`ModuleLoadError SYNTAX_ERROR` wrapper for real syntax errors),
the `Function`-token gate is ADR-0641's. Fault: `sibling-drift` (analysis parse goal ≠ Node's compile
goal). No compat row.

## Acceptance

1. Parity case under `tools/node-parity-runner/cases/modules/`: each table row
   gives Node's stdout/exit; rows 2–3 RED on current main, rows 1 and 4 guards
   (green today). → scenario

## Challenge

challenge: 2026-11-23 — finding capture; no premise critic (README §Challenge)
