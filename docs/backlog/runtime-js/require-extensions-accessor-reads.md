---
area: runtime-js
status: draft
title: require() of an ES module file reads an accessor-defined require.extensions hook as often as Node
created: 2026-12-20
why: the loader selects the extension once to route ES module files and again in executeCjs, so a getter on `require.extensions['.js']`/`['.foo']` runs more often than in Node and a getter that rewrites the file feeds stale bytes to the default ES module path
sources: [PR-971-review-r1-2026-12-20]
code: [packages/runtime-js/src/module-loader/loader.ts, packages/runtime-js/src/module-loader/cjs.ts]
---

## Context

PR #971 cross-review round 1, reproduced 2026-12-20 (Node v24.16.0 `node main.cjs`; rifty
`createModuleLoader` over MemoryFsSync). `main.cjs`: `let reads = 0;
Object.defineProperty(require.extensions, KEY, { configurable: true, get() { const i = ++reads; return (m) => (m.exports = i); } });
console.log(require(FILE), reads);`, FILE holding `export const x = 2;`.

| FILE, KEY | Node | base `7e50610dc` | HEAD `e70aebe25` |
|---|---|---|---|
| `x.js` under `"type": "module"`, `.js` | `2 2` | `3 3` | `3 3` |
| `x` (no extension), `.js` | `1 1` | `1 1` (loaded as CJS) | `2 2` |
| `x.foo`, `.foo` | `2 2` | `2 2` (loaded as CJS) | `4 4` |

Gemini (same review): a `.js` getter that rewrites extensionless `cli` (`export const k = 1` →
`k = 2`) and returns the default hook: Node `k: 2`, rifty `k: 1` (`loadDefaultEsm` gets the
pre-getter read). Cause: `loadSync` routes by `jsHookReplaced` (`usesLoaderDefaultJs` →
`selectCjsExtension`, or a direct `.js` read), then `executeCjs` selects again.
