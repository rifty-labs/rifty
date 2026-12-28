---
area: runtime-js
status: draft
title: "`module.registerHooks()`: a `source` a `load` hook gives `nextLoad` in its context is the text that loads, as in Node"
created: 2026-12-25
why: rifty ignores that `source` and runs the file's own text, silently; a hook that hands its text on through `nextLoad` instead of returning it has no effect
sources: [docs/public/compat/modules.md, docs/adr/runtime-js/0652-module-registerhooks-runs-node-s-loading-steps-beside-the-loader-s-own.md]
code: [packages/runtime-js/src/module-loader/hooked-loading.ts]
---

## Context

Found in the review of #1208; in main since #1540, the same for `.js` and `.ts`.

```js
// m.js, in a "type": "module" package
export const n = 2;
// main.mjs
import { registerHooks } from 'node:module';
registerHooks({
  load: (url, context, nextLoad) => nextLoad(url, { ...context, source: 'export const n = 99;' }),
});
console.log((await import('./m.js')).n);
```

`node main.mjs`: Node v24.16.0 prints `99`, rifty prints `2`, both with exit code 0. rifty's last
`load` step of `import` (`loadImport`, `step`) reads the file and never `context.source`. `require`
is not probed.

Three more differences of the same hooks, loud or a repeated call, not a wrong text:

- A `resolve` hook gives `format: 'commonjs'`, no `load` hook, `require('./m.js')`: Node goes by the
  file's name and prints `2`, rifty throws `ModuleLoadError SYNTAX_ERROR`.
- `require` of a text with top-level `await` a `load` hook gave, then `import` of it: both throw
  `ERR_REQUIRE_ASYNC_MODULE` first; Node keeps the job (the hook ran once), rifty asks the hook again.
- `import './a.cjs'; import './b.cjs'` where `a.cjs` requires `./b.cjs`: `import` has loaded `b.cjs`, `a.cjs`
  runs first, and its `require` asks the `load` hook for `b.cjs` again (Node: once, the text `import` got).
