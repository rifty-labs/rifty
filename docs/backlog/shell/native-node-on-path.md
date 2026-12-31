---
area: shell
status: draft
title: A program whose `env node` finds a native binary `node` first on `PATH` is refused
created: 2026-12-31
why: "`npm run build` in a project with npm's `node` package in its `node_modules` stops at `shell.script.encoding`; on Linux it runs"
sources: [PR-2147, docs/public/compat/package-tooling.md]
code: [packages/shell/src/executable-file.ts, packages/shell/src/commands/npx.ts, tests/integration/npx-shebang-node-options.test.ts]
---

## Context

npm's `node` package links a native binary at `node_modules/.bin/node`, and `npm run` and `npx` put
that directory first on `PATH`. `startFile` (`executable-file.ts`) finds the file there for
`#!/usr/bin/env node` and reads the binary as a sh file: `NotImplementedError('shell.script.encoding')`,
status 1. rifty cannot run the binary; its own node stands where the machine's does.

Reproduction: `node_modules/.bin/node -> ../node/bin/node`, an ELF file; `tool` starts with
`#!/usr/bin/env node`, `opts` with `#!/usr/bin/env -S node --require ./setup.cjs`; both in `.bin`,
`PATH=/usr/local/bin:/usr/bin:/bin`. npm 11.21.3 and Node 24.16.0 beside `runNoCoiProjectCommand`,
2026-12-30 (main 6812e6bc14; the last column with PR 2147):

| Line | npm | main | PR 2147 |
|---|---|---|---|
| `npx tool`, `npm run` of `npx tool` | 0 | 0 | 0 |
| `npx` of a sh program that runs `node file`, or of `#!/usr/bin/env inter` where `inter` is an `env node` program | 0 | refused (`runtime-js.bin-launcher`) | refused |
| `npx opts` | 0, with the option | 0, the option dropped | refused |
| `npm run` of `tool` or `opts`, `PATH=./node_modules/.bin:$PATH tool` | 0 | refused | refused |
| `tool` typed in the terminal (`.bin` not on `PATH`) | not found | 0 | 0 |

`npx tool` runs by a check of its own in `commands/npx.ts` (`startsNativeNode`), kept narrow: no node
options. It takes the first file `node` on `PATH`, where `execvp` goes past one whose interpreter is
absent, and folds `link/..` as text: `npx tool` is refused there, on main it ran. The lookup in `startFile` is where every row belongs (another manager's task B39); the check
in `npx.ts` goes with it. A prototype there, a binary named `node` taken for this machine's node, gave
npm's answer in every refused row.

Reach: the package has no binary of its own, its `preinstall` installs `node-<platform>-<arch>`, for
rifty `node-rifty-wasm32`. A project brought with its `node_modules` has one. Its install in rifty: not run.
