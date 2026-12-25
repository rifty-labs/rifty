---
area: distribution
status: draft
title: Without COI, `child_process.spawn('npx', …)` with the original npm image takes 62–77 s where the same `npx` typed in the shell takes 4–14 s
created: 2026-12-24
why: scripts and tools start `npx` as a child; it answers right, but after more than a minute
user_story: As a developer in a no-COI sandbox, I want a script's `spawn('npx', ['tsc', '--noEmit'])` to take about what `npx tsc --noEmit` takes, but today it runs 4–5 times longer
sources: []
code: [packages/runtime-js/src/builtins/child_process.ts, packages/workbench/src/workers/no-coi-owner-core.ts, tools/publishing/npm-image.mjs]
---

## Context

`createSandbox({ requireCrossOriginIsolation: false, storage: { persistence: 'ephemeral' },
toolchain: { npmImageUrl, … } })` with the original npm image (`buildNpmImage()`), Chromium. Found
while reviewing PR #1049 (TypeScript 7), on its tree; not run on `main` alone. Loaded shared
machine: the ratio is the finding, not the seconds.

Project `/app`, no registry package needed: `package.json`
`{"name":"app","private":true,"dependencies":{"hello":"1.0.0"}}`; `.npmrc` `update-notifier=false`;
`node_modules/hello/package.json` `{"name":"hello","version":"1.0.0","bin":"cli.js"}`;
`node_modules/hello/cli.js` = `#!/usr/bin/env node` + `console.log("hello")`; and two scripts:

```js
// set.cjs
const fs = require('fs');
fs.mkdirSync('node_modules/.bin');
fs.symlinkSync('../hello/cli.js', 'node_modules/.bin/hello');
fs.chmodSync('node_modules/hello/cli.js', 0o755);
// sp.cjs
const t = Date.now();
require('child_process').spawn('npx', ['hello'], { stdio: 'inherit' })
  .on('close', (c) => console.log('closed', c, Date.now() - t));
```

`project.run(line).completion`, in this order in one sandbox:

| line | exit | ms | output |
|---|---|---|---|
| `node set.cjs` | 0 | 6 079 | |
| `npx hello` | 0 | 10 928 | `hello` |
| `node sp.cjs` | 0 | 74 489 | `hello`, `closed 0 73035` |
| `npx hello` | 0 | 4 378 | `hello` |

So 73 035 of the 74 489 ms lie between the `spawn` call and `close`.

A real tool, a day earlier on the PR's previous head: `typescript@7` installed by the same npm. A
script that runs `spawn('npx', ['tsc', '--noEmit'])` took 76 889 ms in one sandbox; 67 398 and
62 566 ms in another, where `npx tsc --noEmit` typed after them took 13 983 ms. With COI, same
project, npm and day, the two are about equal: the script 20 544 ms, `npx tsc --noEmit > log.txt`
19 029 ms (one run each).

Not measured: where the time goes, a quiet machine, `spawn('npm', …)`. With rifty's built-in npm
the call does not run at all: `runtime-js/child-process-spawn-npm-and-bin-via-shell.md`.
