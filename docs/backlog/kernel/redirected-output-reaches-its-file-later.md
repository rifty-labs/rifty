---
area: kernel
status: draft
title: What a program writes to a redirected stdout is not in the file yet when it looks
created: 2026-12-26
why: "`node x > f` sends each write to the owner as a message; the owner puts it in `f` later. A program that asks for the file's size or reads it right after gets the old one; Node's write is done when the call returns."
user_story: "As a developer, I want `fs.fstatSync(1).size` or `fs.statSync('f').size` to count what my program has just written to `> f`, but it may answer a smaller size."
sources: [docs/adr/kernel/0340-sequenced-worker-stdio-reconstructs-cross-port-write-order.md, docs/adr/runtime-js/0544-initialize-redirected-stdout-lazily-through-node-filesystem-writes.md, docs/backlog/kernel/inherited-output-passes-through-its-parent.md]
code: [packages/kernel/src/worker-stdio-drain.ts, packages/shell/src/fds.ts, packages/runtime-js/src/builtins/fs-stdio.ts]
---

## Context

#1629 review, 2026-12-26, Chromium Workbench. 50 times `fs.writeSync(1, 'a')`, then the size; how
often it is not the bytes written so far (Node 24.16.0: never):

| Line | by | wrong |
|---|---|---|
| `node x.cjs > g` | `fs.statSync('g')` | 38 |
| `node x.cjs > f 2>&1` | `fs.fstatSync(1)` | 38 |
| the same, the program a child with `stdio: 'inherit'` | `fs.fstatSync(1)` | 50 |
| `node x.cjs 2> f` | `fs.fstatSync(2)` | 13 |

The first row does not depend on #1629: it changed neither the write nor the stat by path; `fstatSync(1)`
was `EBADF` before it.

## Direction

The same root as `inherited-output-passes-through-its-parent`: an output write is a message, not a
call. Its first step (price a synchronous write) answers this one too: a write to a file output that
returns when the owner has it in the store.

## Acceptance

The table's lines give Node's answers in a browser row; `npm run build > log` no slower than its
measured spread.
