---
area: runtime-js
status: draft
title: fs.close and fs.closeSync close a standard descriptor (1, 2) as Node
created: 2026-12-01
why: rifty's fs.close(1) is EBADF where Node closes stdout, so a write stream over fd 1 or 2 (`fs.createWriteStream(null, { fd: 1 })`) writes its bytes and then emits an error, uncaught in a program that has no listener
sources: [docs/backlog/epics/node-streams-as-in-node/map.md]
code: [packages/runtime-js/src/builtins/fs.ts, packages/isolate-host/tests/fixtures/fs-streams/fds.cjs]
---

## Context

If the parent closes fd 0 immediately after an async spawn with inherited stdin, bytes queued with EOF at close are lost to the child and it sees an empty EOF, while Node's child keeps its own descriptor and reads the remaining bytes.

Found by the critic of unit 9-i (2026-12-01), isolate guest vs Node v24.16.0: `createWriteStream(null, { fd: 1 }).end('out')` → Node
`finish close`, exit 0; guest `finish`, `error EBADF/close`, `close` (`fds.cjs`, case `stdout`). `fs.closeSync` deletes a record of
`fdTable`, which holds no 1 and 2 (`closeSync(0)` is served). Before that unit the stream itself was a loud gap
(`NotImplementedError fs.createWriteStream.fd`). `autoClose: false` is Node's. `{ fd: 2, flush: true }`: Node `EINVAL fsync`.

Kernel Worker too (parity runner `node-cli-eval`, main `4622f9a03d`, 2027-01-01):
`node -e 'require("fs").closeSync(2);queueMicrotask(()=>{throw new Error("boom")})'` → Node status 1, stderr empty; rifty
status 1, `Error: EBADF: bad file descriptor, close` from the `closeSync`.

Owner: runtime-js (fs). Trigger: a program that writes its output through a stream over fd 1 or 2 and lets it close.
