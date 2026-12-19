---
area: runtime-js
status: draft
title: "Two children inheriting one stdin each get every chunk; Node gives a chunk to one reader"
created: 2026-12-18
why: "A parent that spawns two `stdio: 'inherit'` readers (a task runner, `concurrently`-style tools) and gets one line typed or piped: Node hands it to one child, rifty to both, so a line can answer two prompts or run twice"
user_story: "As a user running a script that starts two interactive children on the terminal, I want my answer to reach one of them, but today both receive it"
sources: [docs/public/compat/process.md, docs/backlog/runtime-js/sh-children-share-stdin.md, docs/backlog/runtime-js/reference/child-stream-stdin/pause/README.md]
code: [packages/runtime-js/src/builtins/process-stdin-reader.ts, packages/runtime-js/src/builtins/process-stdin-inherit.ts]
---

## Context

Found in the #929 cross-review (on #915's surface). `makeStdinReader`'s `flush()` delivers each
pending chunk to every registered inheritor (`for (const inheritor of inheritors) inheritor.data(data)`,
on main since 5e7da8be18, 2026-10-20; #915 does not change it). Not TTY-specific.

Node v24.16.0, `parent.cjs` spawning two `stdio: 'inherit'` children that each wait for one chunk,
`abc⏎` written once — 3 runs under a PTY and 3 over a pipe: one child gets `"abc\n"`, the other
`none` (fd 0 is shared; one read wins). rifty (in-process parity runner, `kind: 'child-worker'`,
stdin `abc\n`, children `stdio: ['inherit', 'pipe', 'inherit']`): `["got:\"abc\\n\"","got:\"abc\\n\""]`,
Node `["got:\"abc\\n\"","none"]`. Evidence: `rifty-npm-pnpm-research/terminal-tty/inherit-dup/`
(`parent.cjs`, `probe.py`, `node-v24.16.0.txt`, `rifty-parity.txt`).

Same class as `sh-children-share-stdin` and `child-process-stdio-stream-slot` (rifty copies where
Node shares fd 0); declared sibling: a parent reading beside an async inheritor gets the same bytes
(compat process.md «Inheriting a Workbench pipe»).

## Question

How do concurrent readers of one inherited fd 0 split its bytes as Node does (each read takes what it
reads)? A coordination mechanism: §Class-kill inventory first, with `sh-children-share-stdin`'s shared
reader and `terminal/stdin-read-demand` (reads drive the move) as candidates for one mechanism.
