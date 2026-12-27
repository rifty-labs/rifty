---
area: distribution
status: draft
title: "SDK: a new sandbox's `runtime.eval` starts in `/workspace`, a directory nothing has made"
created: 2026-12-27
why: "a program's first relative write in `runtime.eval` fails with ENOENT, and `mkdirSync('a/b', { recursive: true })` never returns: the Worker spins until the sandbox is disposed"
user_story: "As an embedder, I want `runtime.eval(\"fs.writeFileSync('a.txt', '')\")` to work in a sandbox I just made, as `node -e` does in a directory, but today it throws ENOENT."
sources: [tests/integration/fixtures/workbench-vite-consumer/src/copied-worker-proof.ts]
code: [packages/rifty/src, packages/runtime-js/src/builtins/fs-entry-ops.ts]
---

## Context

Measured 2026-12-27, no-COI SDK, Chromium, `createSandbox({ toolchain })`, no file written before (`8ae0e10f7`):

| `runtime.eval` | answer |
|---|---|
| `process.cwd()` / `readdirSync('/')` | `/workspace` / `[]` |
| `mkdirSync('one')`, with or without `recursive` | `ENOENT` |
| `mkdirSync('a/b', { recursive: true })` | never returns |
| the same after `mkdirSync('/workspace')`, or by an absolute path | made |

`mkdirp` is right: Node v24.16.0 in a removed cwd does the same, `ENOENT` for `one` and an endless loop for `a/b`
(`MKDirpSync` pushes both names again). What differs is the start: a Node process does not begin in a directory that was
never there. It hung the packed CI lane for its whole 28 minutes (run 52029611897).

Open: is `/workspace` made with the sandbox (it then shows in `readdirSync('/')` and in what an embedder saves), and do the
other hosts' `runtime.eval` start the same way (COI SDK not measured).

## Challenge

challenge: 2026-12-27 — finding capture; no premise critic (README §Challenge)
