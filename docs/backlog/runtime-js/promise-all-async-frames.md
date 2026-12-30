---
area: runtime-js
status: draft
title: An error's `stack` stops at `await Promise.all(…)`
created: 2026-12-28
why: Node prints who awaited (`at async Promise.all (index 1)` and every caller above it); rifty's `stack` ends below that line, so a report does not name the program's own function
sources: [Node-v24.16.0-probe]
code: [packages/runtime-js/src/internal/error-stack-hook.ts, packages/runtime-js/src/module-loader/async-context-rewrite.ts]
---

## Context

`node main.mjs`, live Node v24.16.0 against rifty (`child-worker` parity, 2026-12-28, PR #1901 review):

```js
async function bad() { await 1; throw new Error('x'); }
async function go() { await Promise.all([1, bad()]); }
try { await go(); } catch (e) { console.log(e.stack); }
```

Node: `at async Promise.all (index 1)`, `at async go (main.mjs:3:23)`, `at async main.mjs:4:7`; rifty has none of the
three. `await bad()` in place of `Promise.all` has its frames. The cause is not looked for; `code` names where to begin.
