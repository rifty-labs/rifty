---
area: runtime-js
status: draft
title: Parents can send bytes to a child through its stdout or stderr pipe on Linux
created: 2026-12-16
why: A parent using the reverse direction of a spawned pipe cannot send data to a child reading fd 1 or 2.
sources: [docs/public/compat/process.md]
code: [packages/kernel/src/child-output.ts, packages/runtime-js/src/builtins/stdio-fd-source.ts]
---

## Context

Run with `node -` on Linux with Node v24.16.0. A fresh default child pipe carries bytes in both directions.

```js
const child = require('node:child_process').spawn(process.execPath, ['-e', `
  const b = Buffer.alloc(1);
  require('fs').readSync(1, b);
  process.stdout.write(b);
`]);
child.stdout.on('data', b => console.log(process.version, 'reply', String(b)));
child.stdout.write('X');
```

Observed `v24.16.0 reply X` on both pipes (replace `stdout` with `stderr` and `1` with `2` for the second). Rifty's parent historically exposed a Readable.
On the generated core, the parent pipe has Node's Duplex lifecycle but the transport
only receives output. Writing back throws `NotImplementedError('child_process.output.reverseWrite')`.
The stdin transport and fd sharing in spawn options are separate cases.
