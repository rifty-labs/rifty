---
area: runtime-js
status: draft
title: "`vm.createContext` accepts an object that refers to itself, as in Node"
created: 2026-12-23
why: "a sandbox with a cycle (`w.window = w`, the usual shape of a DOM window) ends in `RangeError: Maximum call stack size exceeded` where Node creates the context, so happy-dom's `new Window()` fails"
user_story: As a developer who builds a DOM in a script with happy-dom, I want `new Window()` to work as in Node, but today it throws `RangeError: Maximum call stack size exceeded`
sources: [PR-1026, ADR-0142, docs/public/compat/modules.md]
code: [packages/runtime-js/src/builtins/vm/membrane.ts]
---

## Context

Measured 2026-12-23 with the parity runner (QuickJS engine), Node v24.16.0; same on `c9ec2f40b`:

```js
const vm = require('vm');
const w = {}; w.window = w;            // also: w.a = {}, w.a.up = w; or w.a.me = w.a
vm.createContext(w);
console.log(vm.runInContext('1+1', w)); // Node 2; rifty RangeError: Maximum call stack size exceeded
```

Workbench terminal, `happy-dom@21.0.4` (`BrowserWindow.js` calls `vm.createContext(this)`):
`new Window()` throws the same `RangeError`, Node builds the window; `new GlobalWindow()`, which
vitest's environment uses, works. happy-dom loads at all only since ADR-0641.

Dedup: no backlog, trap or declined row for cycles in a sandbox; `vm-context-arg-validation` and
`vm-quickjs-stale-host-fields` own other faults of the same seeding.

## Next

Owner runtime-js (vm). Trigger: a real program that builds a window or a cyclic sandbox.
