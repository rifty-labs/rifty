---
area: runtime-js
status: draft
title: fs.watchFile in a same-realm child runs on the parent's timer
created: 2026-12-23
why: A child whose only work is fs.watchFile exits before the first change it waits for.
sources: [packages/runtime-js/changes/fs-watch-one-tick.md]
code: [packages/runtime-js/src/builtins/fs-watch.ts, packages/runtime-js/src/builtins/timers.ts]
---

## Context

In-process spawn on #1084. `child.js`, run by `exec('node child.js')`; the parent appends to `f` 300 ms
after `ready`:

```js
const fs = require('fs');
const own = process;
fs.watchFile('f', { interval: 50 }, () => { console.log('seen', process === own); fs.unwatchFile('f'); });
console.log('ready');
```

Linux Node v24.16.0 prints `ready`, `seen true`. In-process rifty prints `ready` and exits.

`watchFile` arms the realm's `setInterval`, so nothing holds the child. `pollers` is one map per realm:
two processes watching one path share an entry, armed by the first. #1084 fixed the same for `fs.watch`
(`WatchPoll` is keyed by the process's timers).
