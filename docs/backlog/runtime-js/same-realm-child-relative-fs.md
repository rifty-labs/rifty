---
area: runtime-js
status: draft
title: Relative fs calls in a same-realm child ignore its explicit cwd
created: 2026-12-16
why: A file child reports its project directory but cannot find a file there by relative name.
sources: [docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/child_process-exec.ts, packages/runtime-js/src/builtins/fs-path.ts, packages/runtime-js/src/builtins/process.ts]
---

## Context

In-process spawn on #828. Put `data.txt` and this `child.cjs` in a subdirectory, neither in the parent.
Run `require('child_process').spawn('node', ['child.cjs'], { cwd: subdir }).stdout.pipe(process.stdout)`
with an absolute subdirectory path.

```js
const report = () => console.log(process.cwd(), require('fs').existsSync('data.txt'));
report();
require('zlib').gzip('hello', report);
```

Linux Node v24.16.0 prints the subdirectory and `true` twice. In-process rifty with MemoryFsSync
prints the subdirectory and `false` twice, including before compression. The child's `cwd()`
reads `childCwd`. `fs-path.ts` reads the realm's `getProcessCwd()`.

Revisit with child process ownership. Distinct from the default cwd in
[parity cjs mode](parity-cjs-same-realm-child-host-cwd.md) and [renames](cwd-held-directory.md).
No matching explicit-cwd item in the epic maps, traps or declined concepts.
