---
area: runtime-js
status: draft
title: util.aborted retains unused signals and settles extra promises when a resource is reused
created: 2026-12-12
why: A long-lived resource can retain abandoned signals. After GC, aborting a shared signal can run more continuations than on Node.
sources: [PR-779, docs/public/compat/process.md, docs/backlog/runtime-js/stream-core-abort-listeners-host-event-target.md]
code: [packages/runtime-js/src/builtins/util-aborted.ts, packages/runtime-js/src/builtins/util-aborted.test.ts]
---

## Context

The browser and in-process hosts share `hostAborted`. Its finalizer holds a removal
closure that captures the signal and listener for each registration. The isolate
binds Node's own `aborted`. This finding concerns the lifetime of registrations
while the resource stays live, separate from delivery after an earlier listener
calls `stopImmediatePropagation()`.

Reproduce from the repo root at `e51ff8b1d` with Node v24.16.0. Keep one resource
and all 17 promises. Drop 12 controllers and register five times on a kept signal.

```sh
node --expose-gc --input-type=module <<'JS'
import { aborted as node } from 'node:util';
import { installAbortSignalPatch } from './packages/io/src/index.ts';
import { aborted as rifty } from './packages/runtime-js/src/builtins/util-aborted.ts';
installAbortSignalPatch();
for (const aborted of [node, rifty]) {
  const owner = {}, kept = new AbortController(), settled = [], promises = [];
  const refs = Array.from({ length: 12 }, () => {
    const signal = new AbortController().signal;
    promises.push(aborted(signal, owner));
    return new WeakRef(signal);
  });
  for (let i = 0; i < 5; i++)
    promises.push(aborted(kept.signal, owner).then(() => settled.push(i)));
  for (let i = 0; i < 4; i++) { await new Promise(setImmediate); gc(); }
  kept.abort();
  await new Promise(setImmediate);
  console.log(refs.filter(r => r.deref()).length, settled, promises.length, owner);
}
JS
```

Observed in-process, in order of execution. Columns give surviving dropped signals,
settled indices on the kept signal, promise count and resource.

```text
0 [ 4 ] 17 {}
12 [ 0, 1, 2, 3, 4 ] 17 {}
```

Node settled only the last call. The installed rifty mirror settled all five.
A separate run with ten dropped controllers and three calls gave Node `0 / [2]`
and rifty `10 / [0, 1, 2]`. These counts are Node observations, with no browser GC
result inferred. Track under [`util.aborted` compatibility](../../public/compat/process.md)
until the host mirror matches Node for both cases.
