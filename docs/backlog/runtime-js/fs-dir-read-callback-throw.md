---
area: runtime-js
status: draft
title: A throw from the callback of a `fs.Dir` read that fetched an entry by I/O is uncaught; Node calls the callback again with it
created: 2026-12-24
why: Node hands the error back to the same callback and the process goes on; rifty ends the process, or tells its `uncaughtException` listeners
sources: [Node-v24.16.0-probe, docs/backlog/runtime-js/same-realm-child-async-throw-ownership.md]
code: [packages/runtime-js/src/builtins/fs-dir.ts]
---

## Context

Found checking the PR #1431 review. Parity runner, `child-worker`, main 8a317e5c0, Node v24.16.0:

```js
const fs = require('node:fs'); // sub holds two files
let calls = 0;
process.on('uncaughtException', (e) => console.log('heard', e.message));
process.on('exit', (code) => console.log('calls', calls, 'exit', code));
fs.opendirSync('sub').read((err, entry) => {
  calls++;
  console.log(err && err.message, entry && entry.name);
  throw new Error('first read');
});
```

| Node | rifty |
|---|---|
| `null a` | `null a` |
| `first read undefined` | `heard first read` |
| `calls 2 exit 0` | `calls 1 exit 0` |

The second call throws too, and Node reports that throw to nobody: without the listener it still exits 0.
A throw from a read the buffer answers (`dir.readSync()` first), or from one at the end of the directory,
is an ordinary uncaught error in Node.

Dedup: `same-realm-child-async-throw-ownership` is about which process hears an error, this about whether any does.
