---
area: runtime-js
status: draft
title: "`node:vm` `host` engine: a function with the name of a built-in is deletable, and `function undefined(){}` runs"
created: 2026-12-25
why: "a context script that declares a function named as a built-in gets another result than in Node, with no error: `delete` removes the function, a later `let` of the name runs, and `function undefined(){}` is no SyntaxError"
sources: ["PR #1553 review (Astra 6.3, 2026-12-25)", docs/public/compat/modules.md, docs/adr/runtime-js/0674-node-vm-runs-on-the-page-s-own-engine-by-default.md]
code: [packages/runtime-js/src/builtins/vm/scope-context.ts]
---

## Context

Default (`host`) engine, Node v24.16.0 vs rifty, 2026-12-25:

    node -e "console.log(require('vm').runInNewContext('function Array(){}; delete Array'))"
      Node   false
      rifty  true (`typeof Array` is `undefined` after it)
    node -e "require('vm').runInNewContext('function undefined(){}')"
      Node   SyntaxError: Identifier 'undefined' has already been declared
      rifty  runs, puts the key `undefined` on the context object

Same cause, same probe:

- `function NaN(){}` as `undefined`; both inside `eval` are a `TypeError` with that text in Node, run in rifty.
- `{ function undefined(){} }` runs in both; rifty also puts the key on the context object.
- After `function Array(){}`, `let Array = 1` in a later script of the context: Node `SyntaxError`, rifty runs it.

By code reading: `ScopeContext#declare` skips a name the context's built-ins already own (`Object.hasOwn(this.inner, name)`),
so it is not recorded as declared (`#declared`), and a read-only built-in is not refused. `var Array; delete Array`
equals Node and must stay so. QuickJS: `delete` is Node's, `function undefined(){}` is a `TypeError`.
Compat modules.md, `host` engine table, row "A function with the name of a built-in" ❌.

## Next

Owner runtime-js. Parity first: the scripts above and `var Array; delete Array`, result and keys of the context object.
