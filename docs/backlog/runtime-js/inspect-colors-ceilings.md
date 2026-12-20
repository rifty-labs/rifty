---
area: runtime-js
status: draft
title: "util.inspect colors: three stack-frame rows differ from Node 24.16.0"
created: 2026-12-20
why: inspect `colors` landed as Node's (parity `util/inspect-colors`); three stack-frame marks stay declared — rifty's builtin registry, `url.pathToFileURL`'s replaceable intrinsics, and a Node hang rifty does not copy
sources: [tools/node-parity-runner/cases/util/inspect-colors-declared.case.ts, packages/runtime-js/src/repl/inspect-colors.test.ts]
code: [packages/io/src/repl/inspect-colors.ts]
---

## Context

Finding. `util.inspect(error, { colors: true })` marks the stack frames as Node's `formatError`
(`io/src/repl/inspect-colors.ts`). Declared rows:

- `    at x (node:internal/…:1:1)`: Node greys every `BuiltinModule` id, `internal/*` included;
  rifty checks its builtin registry, which has no internal ids, so the frame prints plain. rifty's
  own stacks carry no `node:internal` frames; a guest-made stack does. Parity
  `util/inspect-colors-declared` `internal-frame`.
- A frame holding the cwd only as a file URL (`file:///my%20project/m.mjs`) needs the cwd's
  `pathToFileURL(cwd).href`; rifty takes it from its `node:url`, whose `pathToFileURL` reads
  `String.prototype.split`/`endsWith`/`startsWith`, `Array.prototype.join`/`push` live (main has
  the same gap on the direct call). A guest replacing them makes the coloured inspect throw where
  Node prints. Parity `util/inspect-colors-declared` `replaced-file-frame`.
- A frame with `node_modules/<pkg>` and no separator after it (`at f (x/node_modules/pkg`): Node
  24.16.0's `markNodeModules` restarts its search at -1 and loops until out of heap; rifty ends
  the marks there. Not runnable as parity; pinned in `inspect-colors.test.ts`.

compat: process.md «`util.inspect` `colors`» ⚠️ links here.

## Challenge

challenge: 2026-12-20 — finding capture; no premise critic (README §Challenge)
