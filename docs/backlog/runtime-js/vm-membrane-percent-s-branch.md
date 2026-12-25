---
area: runtime-js
status: draft
title: a node:vm Map, Set, boxed value or function prints the membrane, not the value
created: 2026-11-25
why: "the membrane carries no slot of a context's `Map`/`Set`, no function source and no `Object.prototype` at the end of a `Date`/`RegExp`/`Error` chain: `Map {}`, `function () { [native code] }`, `date.hasOwnProperty` undefined; silent, every host with vm"
sources: ["PR #449 external review (manager-relayed, 2026-11-25)", docs/public/compat/modules.md]
code: [packages/runtime-js/src/builtins/util.ts, packages/runtime-js/src/builtins/vm/membrane.ts]
---

## Context

A context's `Date`, `Error`, `RegExp` and class instances print and name their class as Node (parity
`vm/value-prototypes`, which declares the shorter prototype chain).

More membrane shapes reached by `%s` (PR #449 review round 2, verified in-process):

- The membrane does not carry a prototype's `Symbol.toPrimitive`:
  `vm.runInNewContext('class P{[Symbol.toPrimitive](){return "P"}}; new P()')` → `String(v)`
  Node `P`, rifty `[object Object]`; `%s` Node `P`, rifty `P {}`. An own
  `[Symbol.toPrimitive]` works (`({[Symbol.toPrimitive](){return "own"}})` → `own` both).
- A context function: `%s` of `vm.runInNewContext('(()=>1)')` → Node `()=>1`, rifty
  `function () { [native code] }` (its `toString` is the host wrapper's).
- An `Error` of a context carries `name`, `message`, `stack` only: `code`, `cause`, `errors` and any other
  own key read `undefined` in the host (Node: the context's values); the same before PR #1393.

What inspect prints otherwise is declared row by row in parity `vm/quickjs-inspect-values-declared` (`Map {}`, `Number {}`,
`[Function: K]`, holes as `undefined`, no extra keys of an array or a `Date`; a Proxy's target under `showProxy`). Compat modules.md "Class, prototype and text of a
`node:vm` value" ⚠️. Neighbour: `runtime-js/vm-quickjs-seed-readonly-and-brand` (membrane
brand), not a duplicate.

Same membrane, a brand check (PR #462 review n5, verified in-process 2026-11-26):
`new StringDecoder('hex').write(vm.runInNewContext('new DataView(new Uint8Array([2,3]).buffer)'))`
→ Node `0203`, rifty `ERR_INVALID_ARG_TYPE … Received an instance of DataView` (the membrane's
`DataView` is no view: `ArrayBuffer.isView` false); a vm `Uint8Array` decodes as Node.

Same membrane shape in `fs` (PR #469 external review, 2026-11-26, in-process; Node v24.16.0 re-run here):
`fs.writeFileSync(p, vm.runInNewContext('new DataView(new Uint8Array([1,2,3]).buffer, 1)'))` → Node
writes `2,3`, rifty an empty file (the membrane value is no view: `ArrayBuffer.isView` false, copied as an
object's elements); `vm.runInNewContext('new ArrayBuffer(3)')` as data → Node `ERR_INVALID_ARG_TYPE`,
rifty not refused. A vm `Uint8Array` writes `1,2,3` in Node (rifty side not re-run here).

## Challenge

challenge: 2026-11-25 — finding capture; no premise critic (README §Challenge)
