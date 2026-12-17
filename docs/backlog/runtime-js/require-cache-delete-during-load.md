---
area: runtime-js
status: draft
title: "Deleting the loading module from `require.cache` makes a later require run it again"
created: 2026-11-22
why: `delete require.cache[__filename]` followed by a recursive require returns partial exports instead of re-executing the module
sources: [PR-421-external-review-round-1]
code: [packages/runtime-js/src/module-loader/cjs.ts]
---

## Context

Reproduced on `05e77a575` with the real memory VFS. While the first load
is still running, `executeCjs` returns its registry record despite deletion.
After it finishes, deletion already works (ADR-0571).

With this `self.cjs` in a fresh directory:

```js
if (!globalThis.once) {
  globalThis.once = true;
  delete require.cache[__filename];
  module.exports = ['outer', require('./self.cjs')];
} else module.exports = 'inner';
```

`node -p "JSON.stringify([require('./self.cjs'), require('./self.cjs')])"`
prints `[["outer","inner"],"inner"]` on Node v24.16.0. The same two
requires via rifty return `[["outer",{}],"inner"]`.

## Challenge

challenge: 2026-11-22 — finding capture; no premise critic (README §Challenge)
