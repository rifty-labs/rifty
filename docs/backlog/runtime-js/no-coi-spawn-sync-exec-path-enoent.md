---
area: runtime-js
status: draft
title: "Without COI `spawnSync(process.execPath)` answers ENOENT for a program that exists"
created: 2026-12-28
why: "A program is told its own Node is missing (`error.code` ENOENT, status null); every other command it could start asynchronously is refused by name as `child_process.spawnSync`"
sources: [docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/child_process-spawn-sync.ts, packages/runtime-js/src/builtins/child_process-commands.ts]
---

## Context

Observed in Chromium without COI, `createSandbox` + `project.run('node a.cjs')` (review of PR #1832; the code is older):

```js
const { spawnSync } = require('node:child_process');
const r = spawnSync(process.execPath, ['-e', 'console.log(1)']);
console.log(r.status, r.error?.code, r.stdout);
```

Node 24.16.0: `0 undefined <Buffer 31 0a>`. Rifty: `null ENOENT undefined`; `spawnSync('git', …)` there throws
`NotImplementedError('child_process.spawnSync')`. By reading: `spawn` takes `execPath` before the command lookup
(`spawnProcess`), `runSync` without the kernel sync API asks `lookupChildCommand`, which does not find that path.

Wanted: the same named refusal as for any other command (`execFileSync`, `execSync` by their own names). Red row first,
in `tests/no-coi`. Dedup: no `spawnSync` + ENOENT item in `docs/backlog`.
