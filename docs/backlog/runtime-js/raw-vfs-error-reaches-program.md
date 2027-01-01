---
area: runtime-js
status: draft
title: A raw VfsError reaches a program from exits that do not convert it to Node's error
created: 2026-12-26
why: A program that switches on err.code/errno/syscall or parses the message gets rifty's internal error (`ENOTDIR: /x`, no errno/syscall) where Node gives its own.
sources: [packages/runtime-js/src/builtins/fs-errors.ts, docs/backlog/runtime-js/spawn-node-eval-arg.md]
code: [packages/runtime-js/src/builtins/worker_threads.ts, packages/runtime-js/src/module-loader/resolved-module-read.ts, packages/runtime-js/src/builtins/node-entry.ts]
---

## Context

`fs-errors.ts` (`toNodeFsError`/`withSyscall`, `fsError`) makes Node's error of a `VfsError`; besides it
call sites that catch one themselves (`process-chdir.ts:20`, `dotenv.ts:160,191`; inside `node:fs`,
`fs-cp/copy-paths.ts`, `fs-opendir.ts`). Observed
(in-process parity runner, main `3a3ec1b70c`, Node v24.16.0), setup `f.txt` a file:

```js
const { Worker } = require('node:worker_threads');
new Worker('./f.txt/x.js').on('error', (e) => console.log(e.name, e.code, e.errno, e.syscall));
```

Node: `Error MODULE_NOT_FOUND undefined undefined`; rifty (same-realm fallback): `VfsError ENOTDIR
undefined undefined` (`worker_threads.ts:248`). Same miss through `require('./f.txt/x')`,
`require.resolve`, a dangling link and a link loop: Node's `MODULE_NOT_FOUND`, as rifty.

Candidate exits with no conversion, not reproduced yet: module loader `resolved-module-read.ts:156` (`readFileReal`, a read
after resolution), `hooked-loading.ts:267,271`, `twin-substitution.ts:77,136`, `check-syntax.ts:49`;
`node-entry.ts:208-209,644,668`; `child_process-commands.ts:143`. One more exit is reproduced:
`child_process-exec.ts:289`, a same-realm `spawn('node', ['nope.js'])` ([spawn-node-eval-arg](spawn-node-eval-arg.md),
probe 2026-12-09: `VfsError: ENOENT: <cwd>/nope.js`, Node `Cannot find module`; the text reaches the parent
on the SDK without `toolchain` since B44: browser-unit `same-realm-exit-output`, row `absent file`).

Dedup: that item is one exit of this class; no other item, trap or declined concept names it;
`fs-errors.ts`'s header does ("a raw `VfsError` leaking to user code is a bug").

## Question

One conversion point for every program-facing exit (a class kill), or per-exit conversion with a
check that fails on a new exit?
