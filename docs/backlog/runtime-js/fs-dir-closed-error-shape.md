---
area: runtime-js
status: draft
title: Reading a closed fs.Dir throws an fs-shaped error where Node throws ERR_DIR_CLOSED
created: 2026-12-26
why: A program that reads a closed directory handle gets another message, extra syscall/path keys and a plain Error prototype.
sources: [packages/runtime-js/src/builtins/fs-dir.ts]
code: [packages/runtime-js/src/builtins/fs-dir.ts]
---

## Context

Observed (in-process parity runner, main `3a3ec1b70c`, Node v24.16.0):

```js
const d = fs.opendirSync('.'); d.closeSync();
try { d.readSync(); } catch (e) { console.log(String(e.stack).split('\n')[0], Object.getOwnPropertyNames(e).join(), Object.getPrototypeOf(e) === Error.prototype); }
```

Node: `Error [ERR_DIR_CLOSED]: Directory handle was closed`, `stack,message,code`, `false` (NodeError).
rifty: `Error: ERR_DIR_CLOSED, readdir '.'`, `stack,message,code,syscall,path`, `true` — `fs-dir.ts:140`
builds it with `fsError('ERR_DIR_CLOSED', path, 'readdir')`.

Dedup: `fs-dir-disposal.md`, `fs-dir-read-callback-throw.md`, `fs-async-option-corners.md` cover other
`fs.Dir` gaps, none this error.
