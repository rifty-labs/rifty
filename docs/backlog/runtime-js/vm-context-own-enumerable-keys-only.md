---
area: runtime-js
status: draft
title: "A QuickJS `vm` context sees and returns only own enumerable string keys of its object"
created: 2026-12-23
why: "`window.Array`, `window.Object` and `window.eval` of a happy-dom `Window` are undefined, so its `enableJavaScriptEvaluation` mode fails with `window.eval is not a function`"
user_story: As a developer who runs page scripts in happy-dom, I want `window.eval('1+1')` to work as in Node, but today `window.eval` is undefined
sources: [ADR-0142, docs/public/compat/modules.md]
code: [packages/runtime-js/src/builtins/vm/membrane.ts]
---

## Context

Measured 2026-12-23, Node v24.16.0 vs rifty (QuickJS engine; the `rewrite` engine gives Node's answers to every row here, ADR-0649):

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

A context's function read by the host loses its own non-enumerable members (2026-12-24, parity-runner and
Chromium; an object keeps them: `Math.max`, `JSON.parse`):

```js
const g = vm.runInContext('this', vm.createContext());
typeof g.Symbol.for;                                              // Node 'function' · rifty 'undefined'
typeof g.Date.now;                                                // the same; Object.keys, Array.isArray, Promise.resolve too
typeof vm.runInNewContext('class A { static s() {} }; A').s;      // the same
```

jest 29.7.0 stops here on QuickJS, the Workbench's engine, once `require.resolve.paths` exists (`require-resolve-paths-module-require`); `__RIFTY_VM_ENGINE=rewrite` avoids the stop. `npm i jest@29.7.0`, `a.test.js` =
`test('adds', () => { expect(1 + 2).toBe(3); });`, `npx jest -i` → Node: 1 passed, exit 0; QuickJS: every
test file fails with `TypeError: undefined is not a function`, exit 1. `jest-environment-node`
(`build/index.js:146`) hands the context's global to `jest-util/build/installCommonGlobals.js`, host code:

- line 71 `const symbol = globalObject.Symbol`, line 74 `symbol.for('jest-native-promise')` ← the stop; then
  `symbol.for` of `jest-native-now`, `jest-native-read-file`, `jest-native-write-file`, `jest-native-exists-file`;
- the next one behind it: `globalObject.Date.now.bind(globalObject.Date)`, value of `jest-native-now`.

The same without jest:

```js
const context = vm.createContext(); const g = vm.runInContext('this', context);
g.Symbol.for('jest-native-now') === Symbol.for('jest-native-now'); // Node true (one registry) · rifty TypeError: g.Symbol.for is not a function
typeof g.Date.now.bind(g.Date)();                                  // Node 'number' · rifty TypeError: … undefined (reading 'bind')
Object.defineProperties(g, { [Symbol.for('jest-native-now')]: { value: Date.now }, 'jest-symbol-do-not-touch': { value: g.Symbol } });
vm.runInContext("typeof globalThis[Symbol.for('jest-native-now')]", context);     // 'function' in both
vm.runInContext("typeof globalThis['jest-symbol-do-not-touch'].for", context);    // 'function' in both
```

The last two are what `expect`, `jest-circus` and `jest-snapshot` read inside the context, so only the
way out to the host is missing.

Why: the engine copies `Object.keys` in and the global's enumerable keys out. An assignment of a
built-in to its own name changes nothing on the guest global, so the copy out cannot see it. Node has
interceptors on the global. An accessor per built-in would see the write, but slows each lookup of
`Math` or `Array` and shows in descriptors.

## Next

Owner runtime-js (vm). Trigger: jest in the Workbench; a program that runs scripts in a
happy-dom window or reads `window.<constructor>`.
