---
area: runtime-js
status: draft
title: No-COI SDK - a child process whose only work is an http server exits at once
created: 2026-12-23
why: a program that spawns its server (a dev runner, nodemon, concurrently) sees it end with code 0 right after "listening"
sources: [docs/adr/kernel/0634-a-pid-names-a-live-process-of-the-project-and-is-not-used-again-in-a-stored-one.md]
code: [packages/runtime-js/src/ipc/no-coi-child-worker.ts]
---

## Context

Found in the review of PR #1046, older than it: main `ba2779f46` and the PR print the same.

```js
const { spawn } = require('child_process')
if (process.argv[2]) {
  require('http').createServer((q, r) => r.end('x')).listen(0, () => console.log('up'))
  process.on('exit', (c) => console.log('exit', c))
} else {
  const c = spawn(process.execPath, [__filename, 'x'])
  c.stdout.pipe(process.stdout)
  setTimeout(() => c.kill('SIGKILL'), 20000)
  c.on('close', (a, b) => console.log('close', a, b))
}
```

| host | output |
|---|---|
| Node 24.16.0, COI Workbench | `up`, after 20 s `close null SIGKILL` |
| no-COI SDK (Chromium) | `up`, `exit 0`, `close 0 null` |

## Next

RED first: this program in `tests/no-coi/fixtures/child-process-programs.ts` against live Node.
