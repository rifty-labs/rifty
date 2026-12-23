---
area: runtime-js
status: draft
title: One edit reaches Vite twice, because every fs.watch polls on its own phase
created: 2026-12-23
why: A user's single save hot-updates the preview twice. The accept callback runs again up to 270 ms later, and an update still loading when the project closes ends in a page error.
sources: [PR #1055, docs/backlog/runtime-js/fs-watch-directory-event-loss.md]
code: [packages/runtime-js/src/builtins/fs-watch.ts]
---

## Context

`fs.watch` starts one 250 ms `setInterval` per watcher. Chokidar 3 (bundled in Vite)
watches a file and its directory, both reporting to the same listener, and drops the
second report only within 5 ms. On Linux both arrive together. In rifty they are as far
apart as the two timers' phases.

Linux x64, Node 24.16.0 vs rifty `d791c5715`:

- Directory watch and file watch started 120 ms apart, 5 writes: within 5 ms of each
  other 5/5 on Node, 0/5 on rifty.
- Packed Workbench, Vite 7.3.6, Chromium, one `message.ts` write at a time: 112 of 160
  writes made two update requests, the second 1–270 ms after the text changed. Vite 5.4.21
  on Node: 0 of 60.
- Project closed while an update loads: HTTP 502, Vite's `Failed to reload`, the accept
  callback gets `undefined`. The packed red of CI run 51354743333 had this error (which
  request failed there is not recorded); the scoped preview proof now unloads the page
  before it closes the project.

Run from the repo root:

```bash
node --import tsx --input-type=module <<'JS'
import { runCase } from './tools/node-parity-runner/src/run-case.ts'
const code = `const fs=require('fs');const sleep=ms=>new Promise(r=>setTimeout(r,ms));(async()=>{
fs.mkdirSync('src');fs.writeFileSync('src/m.ts','0');const seen=[];
const a=fs.watch('src',()=>seen.push(['dir',Date.now()]));await sleep(120);
const b=fs.watch('src/m.ts',()=>seen.push(['file',Date.now()]));await sleep(300);
for(let n=1;n<=5;n++){seen.length=0;fs.writeFileSync('src/m.ts','x'.repeat(n));await sleep(600);
const at=k=>seen.find(e=>e[0]===k)[1];console.log(n,'within 5 ms:',Math.abs(at('dir')-at('file'))<=5)}
a.close();b.close()})()`
console.log(await runCase('watch-phase', { cwd: '/project', code, drainCapMs: 10000 }))
JS
```

## Question

One shared poll per interval and realm, or events from store mutations, which
`fs-watch-directory-event-loss.md` sizes and which would close both items?
