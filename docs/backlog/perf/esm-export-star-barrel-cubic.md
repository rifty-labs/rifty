---
area: perf
status: draft
title: Linking a file of `export *` lines takes cubic time in their number
created: 2026-12-28
why: a barrel of 500 `export *` lines links in 0.5 s and one of 1 000 in 2.3 s, where Node takes about 40 ms with reading the files
user_story: As a developer whose package re-exports its files by `export *` (an icon set, generated API types), I want its import to take no longer than in Node
sources: [packages/runtime-js/src/module-loader/esm-job-linker.ts]
code: [packages/runtime-js/src/module-loader/esm-job-linker.ts]
---

## Context

Found measuring `vm.Module` (ADR-0735), 2026-12-28. The loader over a memory VFS in Node 24.16.0 on Linux, one run a
size, `import { v0 } from './index.js'` where `index.js` has N lines `export * from './m<i>.js'` and each file one export;
Node: the same files on disk, `import()`:

| N | rifty, ms | Node, ms |
|---|---|---|
| 100 | 82 | 9 |
| 250 | 142 | 10 |
| 500 | 484 | 37 |
| 1 000 | 2 286 | 33 |

By `vm.SourceTextModule`, whose graph is the same one, linking alone took 61, 379, 3 216 and 24 866 ms for 250, 500,
1 000 and 2 000 lines, and a chain of 200 files each `export *` of the next 1.2 s.

`linkPreparedGraph` resolves each name (N) through every `export *` line (N), and `linkedDependencyJob` finds the line's
module by a scan of the dependencies (N). A chain copies the set of names being resolved at each step.

Real-world reach unmeasured: no package with 500 such lines in one file was looked for.
