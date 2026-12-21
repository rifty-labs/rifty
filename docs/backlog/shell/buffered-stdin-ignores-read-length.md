---
area: shell
status: draft
title: A pipeline or `< file` stdin answers a read of any length with its whole buffer
created: 2026-12-20
why: sh's `node` child reads sh's stdin with its own length (stdin-read-demand PR 3); a buffered source over-answers, the child's kernel input keeps the surplus and loses it at exit — Node's next command reads it
sources: [docs/backlog/terminal/stdin-read-demand.md, docs/adr/terminal/0619-owner-line-discipline-makes-terminal-stdin-a-node-tty.md, docs/public/compat/process.md]
code: [packages/shell/src/shell.ts, packages/kernel/src/worker-stdin.ts]
---

## Context

Found in the PR #956 review (round 1). `StdinReader.read(signal, length)`
(`packages/shell/src/types.ts`): "a source that honors it keeps the rest".
`bufferStdin` (`shell.ts`) does not: a pipeline's right-hand side and `< file`
get the whole buffer on the first read — in the terminal shell and in every
`sh -c` line (each runs in a new `Shell`, `child-commands.ts`).

A `node` child of `sh` reads sh's stdin on its own demand (`spawnUnder`,
`withChildParent`); its kernel `WorkerInput` queues an over-answer ("More than
asked (a `< file` source): queued as a write") and the bytes it did not read
die with it. Compat: `docs/public/compat/process.md` row «`sh -c`, `exec()`,
`shell: true`», Not Node's.

Probe (parity `kind: 'child-worker'`, Node 24.16.0, PR #956 head + review
fixes), `short.js` = `readSync(0, <1-byte buffer>)`, print `n` and the byte:

| line | Node | rifty |
|---|---|---|
| `printf abc \| sh -c 'node short.js; cat'` | `[0,"1 a\nbc"]` | `[0,"1 a\n"]` |
| `sh -c 'node short.js; cat' < in` (`in` = `abc`) | `[0,"1 a\nbc"]` | `[0,"1 a\n"]` |

On main too (its `spawnUnder` pump copied the whole stdin into the child).
Not the terminal route (`terminal/stdin-read-demand`): the terminal source and
`StdinQueue` honour `length`. Done: both rows match Node as a parity case.

Not reached, unverified: `reader(chunks)` in `script-execution.ts` (sh files;
its pipeline stages are builtins only, an external command throws) and
`makeStdinReader`'s `pullCommand` (`source.read()` without a length, the SDK
command route) — whether a `node` child reads either is open.
