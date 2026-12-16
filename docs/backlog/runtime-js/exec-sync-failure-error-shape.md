---
area: runtime-js
status: draft
title: COI execSync failure error message and code match Node
created: 2026-11-17
why: a failing `execSync` child throws `Command failed with exit code N: cmd` with code ECHILDFAILED; Node throws `Command failed: cmd\n<stderr>` with status/stderr/stdout
sources: [docs/adr/kernel/0011-sync-ipc-sab-atomics.md, docs/public/compat/process.md, docs/backlog/runtime-js/node-builtins-loud-stub-capability-gaps.md]
code: [packages/runtime-js/src/ipc/handlers.ts, packages/runtime-js/src/ipc/recursive-runner.ts, packages/runtime-js/src/builtins/child_process-sync.ts, packages/kernel/src/ipc/sync-dispatch.ts]
---

## Context

REV-12 discovery of the UTF-8 BOM decode fix (2026-11-17), verified by the
sweep's independent verifier. COI `execSync('node fail.js')` reaches
`installRuntimeJsExecSyncHandler` (`handlers.ts`), which on non-zero exit
throws `Error('Command failed with exit code ${code}: ${cmd}\n${stderr}')`
with `code: 'ECHILDFAILED'`, `exitCode`; the kernel forwards
`{name, message, code, errno, syscall, path}` (`sync-dispatch.ts:416`), so the
guest sees `e.code === 'ECHILDFAILED'` (Node: undefined) and no `exitCode`.
Node v24.16.0 (probe: child writes `\ufeffboom\n` to stderr, exits 3,
`execSync('node fail.js', { stdio: 'pipe' })`): `e.message === "Command failed: node fail.js\n\ufeffboom\n"`,
plus `e.status`, `e.stderr`, `e.stdout` Buffers. The async path already uses
Node's format (`child_process-output.ts`). The BOM in the stderr tail is kept
since this fix (`handlers.test.ts`). The COI stdin row documents the error shape.

Dedup: the missing `status`/`stderr`/`stdout` are the error half of the
stdout-only sync-child protocol already named in compat `process.md:118`
(`spawnSync` ❌) and `node-builtins-loud-stub-capability-gaps.md:18`; this item
owns the thrown error's message/code shape, which needs no new protocol.

## Next

Owner runtime-js; trigger: a claimed program that reads `e.status` /
`e.stderr` or matches the message of a failing `execSync`. RED first: an
`exec-sync` parity case with a failing child.

## Early exit with pending input

Owner runtime-js. Trigger when a caller relies on detecting undelivered input.
COI `endExecSyncInput` lets the child result win over `EPIPE`. Its 64 KiB pipe
can reject a tail already buffered by Node. The sync error frame also drops
`status` and `stdout`. See the COI stdin row in `docs/public/compat/process.md`.

Probe with `node caller.cjs` directly and inside a spawned Node child.

```js
// amount.cjs
const fs = require('node:fs');
let left = +process.argv[2], read = 0;
const b = Buffer.alloc(65536);
while (left > 0) {
  const n = fs.readSync(0, b, 0, Math.min(left, b.length), null);
  if (!n) break;
  left -= n;
  read += n;
}
process.stdout.write(String(read));
```

```js
// caller.cjs
const { execSync } = require('node:child_process');
for (const count of [0, 1, 65536, 262144]) for (const size of [131072, 262144]) {
  try {
    console.log(count, size, execSync('node amount.cjs ' + count,
      { input: Buffer.alloc(size, 42), stdio: 'pipe' }).toString());
  } catch (e) { console.log(count, size, e.code, e.status, e.stdout?.toString()); }
}
```

Linux Node v24.16.0 vs Chromium 148 COI, both routes (8c559fe7).
131072 bytes and no reads returned `"0"` on both. With 262144 bytes and
0, 1 or 65536 read, Node threw `EPIPE`, status 0, stdout `"0"`, `"1"` or
`"65536"` respectively. COI returned those strings without throwing.
Full reads returned `"131072"` and `"262144"` on both. Before input delivery
(b29cd6087) both COI nonreaders already returned `"0"` at both sizes.
The native buffering limit is host-dependent.
