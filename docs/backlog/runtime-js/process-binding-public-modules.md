---
area: runtime-js
status: draft
title: "`process.binding('constants')` is not a function, so the Prisma 6 CLI does not start"
created: 2026-12-23
why: rifty's `process` has no `binding`; a program that calls it at load dies with a bare `TypeError`, neither Node's answer nor a named refusal
user_story: As a developer with Prisma 6 in my project, I want `prisma validate` and `prisma generate` to start, but today every `prisma` command ends with `TypeError: process.binding is not a function`
sources: [docs/backlog/npm-client/reference/install-script-cases.md, docs/backlog/runtime-js/process-module-loader-surface.md]
code: [packages/runtime-js/src/builtins/process.ts]
---

## Context

`prisma@6.19.3` bundles `tmp`, which reads
`process.binding("constants")` when it loads (`prisma/build/index.js`); Node still answers it
(deprecated, DEP0111, silent by default). Workbench terminal, COI, at `f10d1a644`:

```
$ node node_modules/prisma/build/index.js -v
TypeError: process.binding is not a function
```

Node 24.16.0, `process.binding(name)`:

- `constants`: `{ os, fs, crypto, zlib, trace, internal }`, `os.errno` and `os.signals` inside
- an allow-list of names answers (`fs`, `buffer`, `natives`, `tty_wrap`, `uv`, …)
- the rest, and any unknown name: `Error: No such module: <name>`

nyc stops at the same call: `node node_modules/nyc/bin/nyc.js node test.js` ends with the same `TypeError`
(`process-on-spawn` and `spawn-wrap` read `process.binding`; 2026-12-27). Its `require` hook itself, istanbul-lib-hook, works.

Prisma's bundle also names `buffer` and `tty_wrap`, not reached by the runs below.

With that one call replaced by the public constants, `-v`, `validate` and `generate`
(with `--no-engine` too) get on to the next wall: they download native engines from
`binaries.prisma.sh`, which sends no CORS header, and end with `Failed to fetch`, exit 1. That one
is not rifty's to close: the engine is a `.so.node`. So this item makes the CLI start, not
Prisma 6 work.

## Next

`constants` from the public modules' constants; an unknown name throws Node's error; an allowed
name rifty has no such object for throws `NotImplementedError('process.binding.<name>')`.
Parity row against live Node for all three.
