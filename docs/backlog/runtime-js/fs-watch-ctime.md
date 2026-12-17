---
area: runtime-js
status: draft
title: A same-owner chown with unchanged mode goes unseen by fs.watch and fs.watchFile
created: 2026-12-17
why: A file watcher can miss a metadata change even after several polls.
sources: [PR #903, docs/backlog/runtime-js/fs-watch-directory-event-loss.md]
code: [packages/runtime-js/src/builtins/fs-watch.ts, packages/vfs/src/links.ts]
---

## Context

Linux Node 24.16.0 emitted both events. Rifty `fae7cb99` advanced ctime
but neither file comparison checks it. This affects a watched file even
without the directory event loss tracked separately. Owner runtime-js,
trigger a guest relying on metadata notifications.

```bash
node --import tsx --input-type=module <<'JS'
import {runCase} from './tools/node-parity-runner/src/run-case.ts'
const code=`const fs=require('fs');
fs.writeFileSync('f','data');
const events=[];
const w=fs.watch('f',e=>events.push(e));
fs.watchFile('f',{interval:25},()=>events.push('watchFile'));
const before=fs.statSync('f');
setTimeout(()=>fs.chownSync('f',process.getuid(),process.getgid()),100);
setTimeout(()=>{w.close();fs.unwatchFile('f');const after=fs.statSync('f');
console.log(JSON.stringify([before.mode===after.mode,after.ctimeMs>before.ctimeMs,events.sort()]))},800);`
console.log(await runCase('watch-chown',{cwd:'/project',code,drainCapMs:5000}))
JS
```

On a 1000:1000 host (default harness exposes the host process),
Node printed `[true,true,["change","watchFile"]]`, rifty `[true,true,[]]`.
