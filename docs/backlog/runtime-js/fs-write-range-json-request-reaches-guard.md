---
area: runtime-js
status: draft
title: "A JSON fs.writeRange request is refused before the owner's mutation guard, as fs.writeChunk's is"
created: 2026-12-22
why: the owner's `fs.writeRange` handler casts its payload (`p as FsWriteRangeRequest`); a JSON request skips the binary decoder and reaches the guard with an unchecked intent
sources: [PR-1002]
code: [packages/runtime-js/src/ipc/fs-handlers.ts]
---

## Context

Found in the PR #1002 review, where `fs.writeChunk` got the same check. Not reachable by an ordinary
program: `SyncRpcFsSync` sends `fs.writeRange` binary only; a JSON request needs a stale or foreign
client. Probe on `a04d9ad23` (real dispatcher, handler and `MemoryFsSync`, `/f` = `[1,2,3]`,
`dispatch({ method: 'fs.writeRange', binary: false, payload })`), each loud, the file unchanged, but
the guard already called with the intent:

- `{path:'/f', position:null, data:[9,9]}` → `TypeError … byteLength called on incompatible receiver [object Array]`, intent `{kind:'write', path:'/f'}`;
- `{path:'/f', position:0}` → the same on `undefined`;
- `{path:5, position:null, data:Uint8Array}` → `TypeError: p.startsWith is not a function`, intent `{kind:'write', path:5}`.

Workbench's guard (package trust) not probed: whether an intent alone moves its state is open.

## Question

Does the guard's state move for a request the store then refuses — and is the fix the same shape check
before `guardVfsMutations` as `fs.writeChunk` has since #1002?
