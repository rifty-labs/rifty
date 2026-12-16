---
area: runtime-js
status: draft
title: Same-realm children share node:buffer exports, constructor and static methods
created: 2026-12-16
why: A child sees parent Buffer patches and can leave its own changes in the parent.
sources: [docs/public/compat/process.md, docs/backlog/runtime-js/no-coi-toolchain-run-builtin-state-leak.md]
code: [packages/runtime-js/src/builtins/buffer.ts, packages/runtime-js/src/builtins/child_process-exec.ts, packages/io/src/buffer.ts]
---

## Context

#828, parity runner in-process, `kind: 'http'`, `cwd: '/project'`. Run `node parent.cjs` with both files there.

```js
// parent.cjs
const b = require('node:buffer');
b.fromParent = b.Buffer.fromParent = b.Buffer.from.fromParent = true;
const c = require('child_process').spawn('node', ['child.cjs']);
c.stdout.pipe(process.stdout);
c.on('close', () => console.log(b.fromChild, b.Buffer.fromChild, b.Buffer.from.fromChild));
```

```js
// child.cjs
const b = require('node:buffer');
console.log(b.fromParent, b.Buffer.fromParent, b.Buffer.from.fromParent);
b.fromChild = b.Buffer.fromChild = b.Buffer.from.fromChild = true;
```

Linux Node v24.16.0 prints `undefined undefined undefined` twice, rifty prints `true true true` twice.
No zlib call needed. Check the allocator slab too when addressing per-process builtins.
Related no-COI item covers consecutive commands. No same-realm child Buffer item in runtime-js,
epic maps, traps or declined concepts.
