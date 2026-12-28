---
area: runtime-js
status: draft
title: "`node --watch` without a file is refused"
created: 2026-12-28
why: "Node runs the program it reads from stdin and waits; no dev script does so"
sources: [docs/public/compat/process.md, "ADR-0734"]
code: [packages/runtime-js/src/node-cli-invocation.ts]
---

## Context

Node v24.16.0, `echo 'console.log(1)' | node --watch`: prints `1`, then
`Completed running ''. Waiting for file changes before restarting...`. The child reads the program from the
inherited stdin; after an edit of a file it loaded stdin is at its end and an empty program runs.

rifty, exit 1: `Not implemented: node.option.--watch (node --watch without a program file: a program on stdin is not watched)`.

## Next

The watcher starts a child without a program argument (`fork` wants a path: `backlog/runtime-js/spawn-ipc-stdio-slot`).
