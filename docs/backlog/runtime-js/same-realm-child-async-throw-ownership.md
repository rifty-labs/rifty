---
area: runtime-js
status: draft
title: Indirect child callbacks can lose their process
created: 2026-07-28
why: An exception during nested spawn timeout handling can reach the root instead of the child.
sources: [ADR-0326, Node-v24.16.0-probe, docs/backlog/runtime-js/stream-core-node-sources.md]
code: [packages/runtime-js/src/builtins/child_process-exec.ts, packages/io/src/streams/child-pipe-callback.ts]
---

## Remaining cases

PR #803 covers timer, IPC, parent-delivered SIGUSR2, stdio and `fs.stat` throws
on the direct file-child route. See parity `child_process/same-realm-callback-owner`.

The proxied stdin and stdout cases now match Node 24.16.0 in
`child_process/same-realm-child-stream-owner`. The immediate parent catches
the throw and observes close.

A nested spawn deadline invoking a guest override of `child.kill` that throws
can report to the root. Other fs callback adapters, promise jobs and
native await are outside the direct callback boundary. See `child-lifecycle-gaps`
for stdin and disconnect ordering.

### Console colours in a promise job

Console colours read the active process's env (`tty-colors.ts` `colorProcess`), so a same-realm
child's console in a promise job decides by its parent's (PR #995 review, parity runner vs Node
24.16.0). Parent `process.env.FORCE_COLOR = '1'`, child spawned with `env: { FORCE_COLOR: '0' }`
running `console.log(1); Promise.resolve().then(() => { console.log(2); console.error(3); })`:
Node child stdout `1\n2\n`, stderr `3\n`; rifty `1\n\x1b[33m2\x1b[39m\n`, `\x1b[33m3\x1b[39m\n`
(a `setTimeout` callback is the child's: plain). On main the console never coloured.

### Descriptors opened in a promise job

A same-realm child's fd belongs to the process active at `open` (`fs-fd-sync.ts` `owner`), so one opened after an
`await` is its parent's and stays open after the child's end, until the parent's (PR #1223 review; ADR-0645):
child `await 0; fs.openSync('/f', 'r')`, parent on `close` counts open fds: Node its own, rifty one more.

### Shell output in a same-realm child

In a file child with captured stdout, run the following (`node child.cjs` on
Linux Node 24.16.0). Node routes `sh-datash-close` to the child pipe. On main
fe5552979 and #814 both strings go to the root descriptor and the child's
captured output is empty. The command runs through the host executor.

```js
const c = require('child_process').spawn('/bin/sh', ['-c', 'echo ok']);
c.stdout.once('data', () => require('fs').writeSync(1, 'sh-data'));
c.stdout.once('close', () => require('fs').writeSync(1, 'sh-close'));
```

### HTTP response callbacks and child output

In a same-realm file child, a direct HTTP response callback runs outside
the child's process. Run `child_process/same-realm-pipe-stdio` with the
`setImmediate` around the pipe removed. The server returns `body`.

```js
http.get({ host: '127.0.0.1', port }, res => {
  res.pipe(process.stdout);
  res.on('end', () => process.stdout.write('TAIL'));
});
```

Linux Node 24.16.0 prints `bodyTAIL`. Main a6af0e88f throws
`dest.end is not a function`. On #814 the pipe closes stdout, so the
last write fails with `ERR_STREAM_WRITE_AFTER_END` and only `body`
arrives. Stderr behaves the same way. Scheduling the pipe through the
child’s `setImmediate` preserves both writes. Cover direct piping when
binding net callbacks to their process.
