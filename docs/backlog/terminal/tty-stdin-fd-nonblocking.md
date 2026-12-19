---
area: terminal
status: draft
title: An empty fs.read(0) on a terminal fails EAGAIN once process.stdin exists
created: 2026-12-19
why: On a terminal, once process.stdin exists, Node's fs.read(0) with no input answers EAGAIN at once; rifty's waits for a key, so a program that ignores EAGAIN and ends on Node keeps running in rifty
sources: [docs/adr/terminal/0619-owner-line-discipline-makes-terminal-stdin-a-node-tty.md, docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/process-stdin-reader.ts]
---

## Context

Found in the #915 R5 confirmation (Codex). Readings (Node 24.16.0 under a PTY;
rifty in-process; `node --import tsx rifty-npm-pnpm-research/terminal-tty/r6-fix/access.mts <label>`
from a checkout root → `r6-fix/access.txt`), no input typed, then `x⏎` after
100 ms:

| program | Node | rifty 01bd813fd, 9f249596d |
|---|---|---|
| `process.stdin; fs.read(0, …)` | `got EAGAIN 0` | `x`, `got ok 2` |
| `fs.read(0, …)` alone | `x`, `got ok 2` | `x`, `got ok 2` |

main has no TTY stdin (a terminal stdin is a pipe there; tty-keys rows do not run
on main). With `process.stdin.unref()` before the read (the R5
scenario): 01bd813fd let the program exit without the callback (`unref()`
released the read's hold); 9f249596d keeps a pending `fs.read(0)` holding, as
Node's libuv fs request does, so a program ignoring EAGAIN waits for a key, or
to the drain cap (`rifty-npm-pnpm-research/terminal-tty/review/r6-codex/compare-base.txt`,
`compare-head.txt`). Pinned: parity `process/tty-stdin-fd-read-eagain` (declared
row, Node reading exact). Compat: process.md "Terminal stdin is a TTY" ⚠️.

## Question

What in Node makes the read non-blocking once `process.stdin` exists (the TTY
handle's open is the likely source, not yet read in libuv/Node), and which
carrier gives rifty the same: a per-process flag set when `process.stdin` is
created on a TTY, or the descriptor table's own `O_NONBLOCK`? Node readings not
yet taken: `fs.readSync(0)` after access, after `setRawMode(true)`, and after
`process.stdin.destroy()`; and an empty open pipe stdin after access (if Node
answers `EAGAIN` there too, the gap predates #915 and is not terminal-only).
