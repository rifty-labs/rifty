---
area: perf
status: draft
title: Linking a file of `export *` lines takes cubic time in their number
created: 2026-12-28
why: `import { AddFilled } from '@fluentui/react-icons'` takes 24 s where Node takes 0.3 s; a barrel of 1 000 `export *` lines 2.3 s, Node 33 ms
user_story: As a developer whose package re-exports its files by `export *` (an icon set, generated API types), I want its import to take about what it takes in Node, but today a program that imports one Fluent icon waits 24 s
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

Published packages, same day and loader, all files in the memory VFS, one name imported (Node: from disk, three runs):

| package | `export *` lines | names | rifty | Node |
|---|---|---|---|---|
| `@fluentui/react-icons` 2.0.348 (`lib/index.js`, its `import` entry) | 62 | about 28 000 | 24.1 s | 0.30-0.32 s |
| `date-fns` 4.4.0 | 245 | about 250 | 0.31-0.52 s | 0.62-0.68 s |

So it is the names that cost, not the lines alone. Not profiled; not timed in a browser. `@aws-sdk/client-ec2` 3.1197.0 has
869 such lines in `dist-es/commands/index.js`, which Node does not load (`main` is CommonJS). Icon sets that list
`export { default as X }` instead (`lucide-react`, `@tabler/icons-react`) have none.
