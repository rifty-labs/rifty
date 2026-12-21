---
area: runtime-js
status: draft
title: fs.watch loses directory events before its first poll and reports changes to grandchildren
created: 2026-12-16
why: A short-lived watcher can miss every change. A nonrecursive watcher can report a child directory when only its contents changed.
sources: [PR #811, docs/public/compat/fs.md, docs/backlog/playground/vite8-vfs-file-watch-non-editor.md]
code: [packages/runtime-js/src/builtins/fs-watch.ts, packages/runtime-js/src/ipc/fs-handlers.ts, packages/workbench/src/workers/owner-vfs-authority.ts, packages/workbench/src/workers/owner-vfs-applied-journal.ts]
---

## Context

Linux x64, Node 24.16.0 vs rifty `2673b8888` (parity runner, direct case also COI Workbench).
`fs.watch` compares directory snapshots every 250 ms by default. A snapshot loses event
order and multiplicity. A directory's mtime changes when an entry is added beneath it.

- Close 5, 50, 100 or 200 ms after creating a file and directory. Node gave
  `rename:a.txt change:a.txt rename:.vite` (3/3), rifty nothing. At 300 ms rifty gave
  `rename:.vite rename:a.txt`, losing the write after create. At 0 ms Node varied.
- Create `node_modules/.vite`. Node reported only `child:rename:.vite` at 5, 50
  and 300 ms. Rifty missed both early windows. At 300 ms it also emitted
  `parent:change:node_modules` on the nonrecursive parent.
- The playground item tracks browser proof of preview updates from non-editor writes.
  These failures need neither Vite nor Git. `fs.watchFile` is a separate polling API.

Run from the repo root. The probe ensures the tmp directory exists on both sides.

```bash
node --import tsx --input-type=module <<'JS'
import { runCase } from './tools/node-parity-runner/src/run-case.ts'
async function probe(nested) {
  const fs = require('fs'), path = require('path'), os = require('os')
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  fs.mkdirSync(os.tmpdir(), { recursive: true })
  for (const ms of nested ? [5, 50, 300] : [0, 5, 50, 100, 200, 300]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w-'))
    const target = nested ? path.join(dir, 'node_modules') : dir
    if (nested) fs.mkdirSync(target)
    const seen = []
    const listen = prefix => (event, name) => seen.push(prefix + event + ':' + name)
    const parent = fs.watch(dir, listen(nested ? 'parent:' : ''))
    const child = nested && fs.watch(target, listen('child:'))
    if (nested) await sleep(20)
    else fs.writeFileSync(path.join(dir, 'a.txt'), 'x')
    fs.mkdirSync(path.join(target, '.vite'))
    await sleep(ms)
    parent.close()
    if (child) child.close()
    else await sleep(400)
    console.log(ms, seen.join(' ') || '(none)')
    fs.rmSync(dir, { recursive: true })
  }
}
for (const nested of [false, true]) {
  const code = '(' + probe.toString() + ')(' + nested + ')'
  console.log(await runCase('watch-directory', { cwd: '/project', code, drainCapMs: 10000 }))
}
JS
```

## Sizing, undecided

One option is to capture create, write, metadata, move and removal events in order
at successful store mutations and release them when the mutation scope completes. The owner journal already publishes revisions.
Its path union cannot recover those facts. COI could register via fs RPC caller context
and deliver internal frames via the existing child control port, including nested relays.
A guest in `Atomics.wait` can dispatch only after the reply. No guest ack before replying.
Local stores need asynchronous callbacks. No-COI children need their Worker message route
beside sync XHR. Bound buffering, report overflow, preserve namespace, ref/unref and
close/abort/scope retirement. No test found pins 250 ms.

Estimated 350–550 production lines for local memory and COI, 200–300 test lines,
another 150–300 production lines for other hosts. Full OS watch parity is a larger scope.
