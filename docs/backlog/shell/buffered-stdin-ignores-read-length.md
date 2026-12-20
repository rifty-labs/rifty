---
area: shell
status: draft
title: A pipeline or `< file` stdin answers a read of any length with its whole buffer
created: 2026-12-20
why: sh's `node` child reads sh's stdin with its own length (stdin-read-demand PR 3); a buffered source over-answers, the child's kernel input keeps the surplus and loses it at exit — Node's next command reads it
sources: [docs/backlog/terminal/stdin-read-demand.md, docs/adr/terminal/0619-owner-line-discipline-makes-terminal-stdin-a-node-tty.md]
code: [packages/shell/src/shell.ts, packages/shell/src/script-execution.ts, packages/kernel/src/worker-stdin.ts]
---

## Context

Found in the PR #956 review (round 1). `StdinReader.read(signal, length)`
(`packages/shell/src/types.ts`): "a source that honors it keeps the rest".
Two buffered sources do not:

- `bufferStdin` (`shell.ts`): the interactive shell's pipeline right-hand side
  and `< file` — the whole buffer on the first read;
- `reader(chunks)` (`script-execution.ts`): a `sh -c` pipeline stage's stdin —
  a whole collected chunk per read.

A `node` child of `sh` reads sh's stdin on its own demand (`spawnUnder`,
`withChildParent`); its kernel `WorkerInput` queues an over-answer ("More than
asked (a `< file` source): queued as a write") and the bytes it did not read
die with it.

Probe (parity `kind: 'child-worker'`, Node 24.16.0, PR #956 head + review
fixes), `short.js` = `readSync(0, <1-byte buffer>)`, print `n` and the byte:

| line | Node | rifty |
|---|---|---|
| `printf abc \| sh -c 'node short.js; cat'` | `[0,"1 a\nbc"]` | `[0,"1 a\n"]` |
| `sh -c 'node short.js; cat' < in` (`in` = `abc`) | `[0,"1 a\nbc"]` | `[0,"1 a\n"]` |

On main too (its `spawnUnder` pump copied the whole stdin into the child).
Not the terminal route (`terminal/stdin-read-demand`): the terminal source and
`StdinQueue` honour `length`.

## Question

Every shell stdin source honours `length` (buffer readers keep the rest), or
the inherited read cuts an over-answer and keeps the surplus for the next
reader? Either closes the probe rows above as a parity case.
