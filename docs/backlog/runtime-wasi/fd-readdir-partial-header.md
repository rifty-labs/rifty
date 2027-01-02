---
area: runtime-wasi
status: draft
title: fd_readdir writes a short header and padding bytes that Node leaves alone
created: 2026-12-26
why: A preview1 guest reusing its directory buffer can observe different bytes even when bufused and complete records agree.
sources: [tools/node-parity-runner/cases/wasi/fd-readdir.case.ts]
code: [packages/runtime-wasi/src/syscalls/fd.ts]
---

## Context

Node v24.16.0 Linux vs rifty. Two 29-byte records, space for one and
four bytes. Both report 33 used. With a buffer filled with 255, Node
preserves bytes 21–23 and 29–32. rifty copies the zero-padded record
and the first four bytes of the next cookie (`record.subarray(0, take)`).
The pagination case consumes only complete records. Revisit these bytes
when changing the runtime-wasi dirent writer.

```sh
node --import tsx --input-type=module <<'JS'
import { WASI_POLL_JS } from './tools/node-parity-runner/cases/wasi/poll-guest.ts'
import { runCase } from './tools/node-parity-runner/src/run-case.ts'
const result = await runCase('dirent', {stdin: [], setup: {files: {'d/a.txt':'', 'd/b.txt':''}}, code: WASI_POLL_JS + `
calls.path_open(3, 0, ...name('d'), 2, 1n << 14n, 0n, 0, 9200);
const dir = view.getUint32(9200, true);
bytes.fill(255, 0, 33);
console.log(calls.fd_readdir(dir, 0, 33, 0n, 9200), view.getUint32(9200, true),
  bytes.slice(21,24).join(','), bytes.slice(29,33).join(','));
`})
console.log(result.diff)
process.exit(result.error ? 1 : 0)
JS
# - 0 33 255,255,255 255,255,255,255
# + 0 33 0,0,0 2,0,0,0
```
