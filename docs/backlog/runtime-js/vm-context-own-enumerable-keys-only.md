---
area: runtime-js
status: draft
title: "A `vm` context sees and returns only own enumerable string keys of its object"
created: 2026-12-23
why: "`window.Array`, `window.Object` and `window.eval` of a happy-dom `Window` are undefined, so its `enableJavaScriptEvaluation` mode fails with `window.eval is not a function`"
user_story: As a developer who runs page scripts in happy-dom, I want `window.eval('1+1')` to work as in Node, but today `window.eval` is undefined
sources: [ADR-0142, docs/public/compat/modules.md]
code: [packages/runtime-js/src/builtins/vm/membrane.ts]
---

## Context

Measured 2026-12-23, Node v24.16.0 vs rifty (QuickJS engine):

```js
const vm = require('vm');
const w = {}; vm.createContext(w);
vm.runInContext('this.Array = globalThis.Array', w);
Object.keys(w);                    // Node ['Array'] · rifty []
const h = Object.defineProperty({}, 'h', { value: 4 }); vm.createContext(h);
vm.runInContext('typeof h', h);    // Node 'number' · rifty 'undefined'
class P { m() {} } const p = new P(); vm.createContext(p);
vm.runInContext('typeof m', p);    // Node 'function' · rifty 'undefined'
```

The same for objects the context object holds: `document.createElement('p')` run in the context of a
happy-dom window is `TypeError: not a function`.

happy-dom 21.0.4 fills its window with the first form (`VMGlobalPropertyScript.js`): its built-in constructors and functions.

Why: the engine copies `Object.keys` in and the global's enumerable keys out. An assignment of a
built-in to its own name changes nothing on the guest global, so the copy out cannot see it. Node has
interceptors on the global. An accessor per built-in would see the write, but slows each lookup of
`Math` or `Array` and shows in descriptors.

## Next

Owner runtime-js (vm). Trigger: a program that runs scripts in a happy-dom window or reads
`window.<constructor>`.
